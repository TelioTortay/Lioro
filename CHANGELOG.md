# Changelog

## 1.3.0

- **Linux**: Lioro now runs on Linux, as a `.deb`, `.rpm`, `.flatpak` or `.AppImage`, with the same window and menus as on Windows.
- **Linux**: two audio drivers, shared (PipeWire, or PulseAudio in stereo) and direct (ALSA). With PipeWire, channels are never mixed: LTC stays on its own, even on an output with more than two channels.
- **Linux**: an unplugged interface is reported, then reopened as soon as it comes back.
- **Timeline**: with only a few cue types, rows keep a sensible height instead of filling all the space. Once there are enough of them, they share it as before.

## 1.2.0

- Lioro devient un logiciel libre, sous licence **GPL v3**, publié sur GitHub. Les licences des bibliothèques sont livrées avec l'app.
- **Mac** : l'app est signée et notarisée par Apple. « Installer Lioro.command » n'est plus nécessaire et disparaît du zip.
- **Mac** : la fenêtre du `.dmg` a son propre fond.
- **Timeline** : un clic molette saisit la timeline avec une main et la déplace, comme dans un PDF. Les lignes suivent aussi en hauteur quand elles dépassent.
- **Timeline** : déplacement et zoom bien plus fluides, surtout sous Windows et sur les écrans rapides. La waveform garde le même aspect ; seules les parties qui entrent dans la vue sont calculées.
- **Windows** : l'installeur a son propre habillage, à l'installation comme à la désinstallation.
- **Windows** : l'icône sur le Bureau est au choix, à la fin de l'installation. Une mise à jour garde votre choix.

## 1.1.0

### Français et anglais

- Lioro est disponible en **français** et en **anglais** : écrans, menus, dialogues, messages d'état et exports. Le choix se fait dans Réglages › Langue : **Automatique** (la langue du système, l'anglais si elle n'est pas disponible), Français ou English. Le changement est immédiat, même pendant la lecture.
- **Page web** : chaque appareil suit sa propre langue. On peut la forcer en bas du choix des cues (Auto, Français, English).
- Le contenu des shows (noms, types de cue, notes) ne change jamais avec la langue.
- **Export CSV** en anglais : colonnes en anglais, virgule comme séparateur et point décimal. L'import lit les deux formats, quelle que soit la langue de l'app.
- **Rassembler** en anglais range les médias dans un dossier « Media » ; « Médias » et « Media » sont reconnus dans les deux langues.
- Mac : le menu Fenêtre est traduit, et les demandes d'accès au réseau local et au micro sont dans la langue du système.

### Interne

- Textes dans `src/shared/i18n/` ; le moteur et les serveurs envoient des messages codés, traduits à l'affichage.
- Autotests ajoutés pour les langues (147 au total).
- **Apps allégées** : l'app Windows n'embarque plus une centaine de modules npm inutiles, ni l'app Mac les autotests.
- **Contenu vérifié à chaque build**, Windows et Mac : un fichier inattendu ou un module manquant arrête la construction (`scripts/app-content.cjs`).

## 1.0.0

Lioro a sa propre interface, redessinée de bout en bout, dans l'app comme sur la page web.

### Nouvelle interface

- **Timeline par type de cue** : une ligne par type sous la waveform, avec le nom et le fondu de chaque cue. Un clic sur le nom d'une ligne ajoute une cue de ce type à la tête de lecture ; « Types de cue… » ouvre leur gestion.
- **Prochaine cue** : un bandeau sous la timeline donne son type, son nom et le temps restant, et se remplit pendant le compte à rebours. La cue en cours et ses fondus sont juste en dessous.
- **Vidéo liée** en vignette sous les morceaux ; un clic l'agrandit au centre, un autre la remet à sa place.
- **Morceaux et cues toujours visibles** : on ne peut plus cacher les deux listes (⌘1 et ⌘2 retirés).
- **Page web** refaite sur le même modèle ; sur téléphone, les onglets sont en bas, à portée de pouce.
- **Page web, actions à venir** : le segment d'une cue va jusqu'à la prochaine cue **du même type**, et non plus jusqu'à la suivante tous types confondus. Des cues de types différents lancées ensemble sont toutes « en cours », chacune avec son segment.
- Nouveau style : police Archivo, fonds unis, une couleur pleine pour ce qui se passe maintenant. Les réglages gardent leurs catégories, leurs icônes et leurs interrupteurs.
- Les shows et les réglages existants s'ouvrent sans changement.

### Fichiers

- Le menu d'import s'appelle maintenant « Importer des cues (CSV)… » ; les fichiers acceptés sont les mêmes.

### Interne

- Police embarquée (licence SIL OFL), servie aussi à la page web : rien n'est chargé depuis Internet.
- Autotests ajoutés pour les lignes de la timeline, la prochaine cue et les segments de la page web (133 au total).
- Ménage dans la documentation, les commentaires et les données d'essai.

## 0.8.3

### Lecture

- **Plus de clic quand on déplace la lecture en cours de route** : un saut (clic sur la timeline, glisser de la tête de lecture, raccourcis) faisait passer le son d'un coup à zéro, puis reprendre. L'ancien et le nouvel endroit se croisent maintenant en 6 ms, même quand les sauts se suivent vite, à la souris.
- La position envoyée à l'interface ne dépasse plus la fin du média de quelques microsecondes, juste avant l'arrêt.

### Interface

- **Plantage de l'affichage des fondus** : changer de morceau ou annuler pendant qu'un fondu était en cours pouvait bloquer l'écran de scène (et la page web).
- **Liste des cues bien plus fluide avec beaucoup de cues** : avec 1 500 cues dans un morceau, la lecture tombait à 13 images/s, parce que toute la liste se redessinait à chaque cue passée. Elle reste maintenant au-delà de 70 images/s. Seules les lignes qui changent sont redessinées, et la liste ne défile que si la cue en cours sort de la vue.

### Fichiers

- **« Rassembler le show et ses médias » avec un nom de show contenant `/ : * ? " < > |`** : la copie échouait. Ces caractères sont remplacés dans les noms de dossier et de fichier proposés.
- **Ouverture d'un show plus robuste** (fichier écrit à la main ou par un autre outil) : nombres infinis, fondus négatifs, ids en double ou qui ne sont pas du texte, timecode de départ invalide, pré-roll démesuré, cues dans le désordre sont corrigés à l'ouverture.

### Interne

- L'horloge commune ne recule plus jamais de quelques microsecondes lors de ses petites corrections.
- **Banc de stress** (`npm run stress [graine] [--long]`) : il pousse le moteur, le LTC, le Follow TC, le MTC, l'OSC, l'import CSV et les fichiers avec des milliers d'entrées aléatoires, et signale tout défaut.
- Spécification du format `.lioro` dans `docs/format-lioro.md`.

## 0.8.2

### Timecode et lecture

- **Faux pré-roll de plusieurs minutes après une mise en veille du Mac** : l'horloge commune aux processus de Lioro s'arrêtait pendant la veille, et un processus relancé ensuite (moteur audio, page rechargée) se retrouvait décalé de la durée de la veille. En lecture, la position affichée partait alors en arrière (« PRÉ-ROLL 282 s » avec le pré-roll désactivé), comme le MTC envoyé et le calage de la vidéo. L'horloge suit maintenant l'heure du système.
- **Latence d'interface absurde ignorée** : une valeur annoncée par le pilote au-delà d'1 s ne décale plus l'horloge de lecture.

## 0.8.1

### Fichiers

- **Dossier du show supprimé pendant qu'il est ouvert** (par exemple la copie rassemblée, ouverte puis effacée) : « Rassembler le show et ses médias », « Ouvrir » et « Nouveau show » ne restent plus sans effet. L'enregistrement automatique, qui échouait sans rien dire, garde maintenant le show comme show « non enregistré » (le dossier supprimé n'est pas recréé) et prévient ; « Enregistrer sous… » permet de le ranger ailleurs.

## 0.8.0

### macOS

- **« Lioro » souhaite accéder au micro**, et non plus « Electron » : l'exécutable de l'app et ses processus auxiliaires s'appellent maintenant « Lioro » et « Lioro Helper », au lieu de garder les noms d'Electron.

### Interface

- **Démarrage plus rapide** : l'interface s'affiche sans attendre la liste des interfaces audio, qui arrive juste après (elle retenait l'écran « Lioro » de 0,2 s environ, et jusqu'à 4 s avec des interfaces lentes à répondre).
- **Zoom de la timeline en butée** : continuer à zoomer au zoom maximal (ou à dézoomer au minimum) ne fait plus glisser la vue ; Maj + molette fait toujours défiler.
- **Passage d'un écran classique à un écran Retina** (ou l'inverse) : la waveform garde sa taille et sa netteté ; elle s'affichait en double et coupée jusqu'au prochain redimensionnement de la fenêtre.
- **Tête de lecture plus fluide à la souris** (timeline et barre de progression) : elle suit le pointeur tout de suite, sans attendre la réponse du moteur audio, qui la faisait parfois accrocher un instant quand on changeait de sens.
- **Fenêtre « À propos » plus sobre** : sans les étiquettes de fonctions ni le grand bandeau ; une fine waveform animée, discrète, sous la version.

## 0.7.1

### Windows

- **Menus dans la barre du haut** : la barre de titre masquée (pour les boutons réduire, agrandir et fermer intégrés) cachait aussi les menus. Lioro dessine maintenant les siens, à son style : Fichier, Édition, Présentation, Aide, avec leurs sous-menus. Survoler un autre menu l'ouvre, comme une barre de menus native. Fenêtre de moins de 1600 px : les menus se rangent sous un seul bouton ☰.
- **Raccourcis des menus** (Ctrl+S, Ctrl+O, Ctrl+Z, Ctrl+1, F11…) gérés par la page, y compris en AZERTY. Dans un champ texte, annuler, couper, copier et coller restent ceux du champ.

### Page web

- **Séquence « À venir » sur ordinateur** : la colonne des noms a une largeur fixe ; quand on élargit la fenêtre, toute la place gagnée va aux barres de la timeline.

## 0.7.0

### Fichiers

- **Double-clic sur un show `.lioro`** : il s'ouvre dans Lioro, sous macOS (type de document déclaré par l'app) comme sous Windows (installateur). Si Lioro est déjà ouvert, le show arrive dans la fenêtre existante : une seule instance de Lioro, donc un seul moteur audio.
- **Icône des shows** : page sombre à coin plié, avec le motif de Lioro et « LIORO ».

### Interface

- **Fenêtre « À propos »** refaite, sur Mac (menu Lioro) comme sous Windows (nouveau menu Aide) : icône, version, waveform animée avec sa tête de lecture, ses cues aux couleurs du show et son timecode qui défile, fonctions principales, signature de l'auteur, versions d'Electron, de Chromium et de Node.

### Waveform

- **Résolution en zoom** : au-delà de ce que donne le cache (un point toutes les 5 ms), le passage visible est recalculé sur l'audio décodé, un point par pixel de l'écran. Plus de gros pixels : le rendu reste le même, en plus fin, jusqu'au zoom maximal (chaque pixel y est analysé sur au moins 0,5 ms de son, pour garder des niveaux lisibles plutôt que du bruit).

### Morceaux

- **Fichier LTC séparé** : dans les réglages d'un morceau, « LTC enregistré » propose « Fichier séparé… » en plus des canaux gauche et droit. Ce fichier ne porte que le LTC, aligné sur le début du média : il n'est jamais joué, le média l'est en entier. Le timecode de départ et la cadence y sont lus (canal gauche, sinon droit), et le timecode envoyé en est régénéré, comme pour un canal du média. Le fichier suit le show quand on le rassemble ou qu'on le déplace.

### Page web

- **Séquence « À venir »** : la timeline (barres) prend l'essentiel de la largeur, le nom des cues une colonne plus étroite, avec le fondu sous le nom.

## 0.6.0

### Page web

- **Séquence « À venir »** : sous la prochaine cue, une ligne par action à venir (numéro, type en couleur, nom et fondu, durée jusqu'à l'action suivante, temps restant), et à droite sa barre sur une échelle de temps qui défile (10, 20, 40 ou 80 s). La cue en cours est surlignée, les lignes lointaines s'estompent.
- **Sur ordinateur**, la waveform devient un bandeau d'aperçu en haut, au lieu d'occuper presque tout l'écran. La disposition ordinateur sert aussi aux tablettes en paysage.
- **Sur téléphone et tablette en portrait**, nouvel onglet « À venir » (entre Cues et Waveform), en colonnes resserrées. Téléphone couché : la séquence à côté du timecode et de la prochaine cue.

### Vidéo

- **Clics rapides sur la timeline en lecture** : la vidéo se recale en moins d'une seconde après le dernier clic, au lieu de rester figée ou de saccader plusieurs secondes. Chaque nouveau saut relance le placement aussitôt ; une vidéo en avance attend l'audio sur son image au lieu de refaire un seek ; une vidéo en retard de plus de 150 ms est replacée plutôt que rattrapée lentement.

## 0.5.0

### Vidéo

- **Lecture plus fluide** : après un déplacement, la vidéo ne saccade plus. Elle se place un peu en avance (la durée d'un déplacement dans le fichier est mesurée et retenue), attend l'audio, puis démarre. L'écart est ensuite mesuré sur les images réellement affichées et rattrapé en douceur, sans nouveau saut.
- **Outils de calage** (en haut à droite de la vidéo) : « Son de la vidéo » superpose sa waveform, en orange, à celle du morceau ; la vidéo reste muette. « Caler auto » cale la vidéo sur l'audio du morceau d'après ce son, à l'image près, et signale un calage incertain. Boutons − / + : une image ; poignée entre les deux : glisser à gauche ou à droite, image par image lentement, par centaines d'un geste rapide (Maj : une image par pixel). Alt + glisser la waveform de la vidéo sur la timeline la déplace. « Caler auto » est aussi dans l'éditeur du morceau.

## 0.4.0

### Timecode

- **Entrée timecode** (Réglages > Timecode > Entrée timecode) : Art-Net Timecode (port d'écoute, paquets de Lioro lui-même ignorés), MTC (entrée MIDI) ou LTC (entrée audio d'une interface, décodé en continu ; cadence reconnue toute seule). Le timecode reçu s'affiche en deuxième tête de lecture orange sur la timeline (flèche au bord s'il est hors du morceau), et sous le bouton Follow TC.
- **Follow TC** (bouton à droite du transport, touche F, OSC `/lioro/follow`, `/lioro/follow/on`, `/lioro/follow/off`, ou MIDI) : la lecture suit le timecode reçu. Elle se lance et se cale dessus, se recale au-delà d'une image et demie, et se met en pause quand le timecode s'arrête ou sort du morceau. Le morceau n'est jamais choisi d'après le timecode : on le choisit soi-même, ou en OSC (`/lioro/track n`), et le suivi continue. Lecture ou pause coupe le suivi ; un déplacement est aussitôt recalé sur le timecode. En suivi, ni boucle ni enchaînement.
- **Sortie MIDI Timecode (MTC)** (Réglages > Timecode) : quarter frames horodatés en lecture, full frame à l'arrêt et après chaque saut, cadences 24, 25, 29.97 DF et 30. Vers une interface MIDI, ou un bus virtuel vers un logiciel du même poste (IAC sur macOS, loopMIDI sous Windows).

### Cues

- **Types de cue** (bouton ⋯ à droite des boutons de cue, clic droit sur l'un d'eux, ⌘T, ou Réglages > Cues) : gestionnaire des types. On peut ajouter, supprimer (avec ses cues, annulable) et réordonner les types par glisser. Pour chaque type : nom, couleur, forme du repère (triangle, rond, carré, écusson, losange) et trois réglages. Masqué : ses cues disparaissent de la timeline, de la liste, de la prochaine cue, de la page web et de la barre du haut (les touches 1 à 9 suivent les boutons affichés). Verrouillé : ses cues ne peuvent plus être déplacées, modifiées ni supprimées. Compte à rebours : affiché ou non avant ses cues.
- **Nouveau show** : Lighting, Video, Pyro, Choreo, Automation et Audio. Notes et Stage restent proposés dans « Modèles » du gestionnaire de types.
- **Fondus affichés** : la prochaine cue indique son fondu. Pendant un fondu, une barre d'avancement à la couleur du type montre le temps restant, dans la vue centrale, sur la vidéo et sur la page web. La page web affiche aussi le fondu de chaque cue et dessine les fondus sur sa waveform.
- **Liste des cues** : un simple clic sur le temps, le nom ou le fondu passe en édition.

### Commandes et automatisation

- **Sortie OSC au passage des cues** (Réglages > Commandes) : chaque type peut envoyer un message OSC, par exemple `/gma3/cmd "Go+ Sequence 1 Cue {label}"`, avec les champs {label}, {type}, {tc}, {fade}, {track} et {n}. Le message part quand la lecture passe sur la cue, pas lors d'un saut.
- **Entrée OSC** : lecture, pause, stop, retour au début, morceau ou cue suivant / précédent, Follow TC, `/lioro/track <n>`, `/lioro/seek <s>`.
- **Entrée MIDI** : mêmes commandes, associées par apprentissage (note, contrôleur ou program change).
- **Setlist** : en fin de morceau, Lioro peut enchaîner le suivant après un blanc réglable. Un bandeau affiche le compte à rebours, et Échap annule l'enchaînement.

### Tempo

- **Tempo par morceau** (éditeur du morceau) : détection automatique du BPM et du calage, avec un avertissement quand la pulsation est peu marquée. On peut aussi saisir le BPM, le taper au clavier (bouton « Taper ») ou le diviser / doubler (÷2, ×2), choisir la mesure (2 à 7 temps) et caler le premier temps sur la tête de lecture.
- **Grille de tempo** sur la timeline : temps en traits fins, mesures en violet et numérotées.
- **Cues aimantées sur les temps** (Réglages > Cues, activé par défaut) : à la création et au déplacement, pour les morceaux qui ont un tempo. Maj en glissant : position libre.
- **Piste de clic** : nouvelle source « Clic » dans le routage des canaux (Sortie audio). Un bip à chaque temps, plus aigu au premier temps de la mesure, décompte pendant le pré-roll, niveau réglable.

### Fichiers

- **Import CSV élargi** (Fichier > Importer des cues (CSV)…) : lit aussi les fichiers aux colonnes en anglais (morceau, type, position, nom, fondu, notes). Les morceaux sont retrouvés même sans leur numéro (« 03 - Nocturne » ou « Nocturne »). Si des morceaux sont absents du show, Lioro propose de les créer (ordre du fichier, TC de début déduit de l'heure des cues, sans audio), de mettre les cues dans le morceau sélectionné, ou de les ignorer. Si le timecode de début diffère, les cues sont recalées sur l'heure de leur TC. Les types Notes et Stage reprennent leurs modèles Lioro.
- **Import de cues (CSV)** : le format de l'export, ou tout CSV avec les colonnes Morceau, Timecode et Type (séparateur « ; », « , » ou tabulation). Les types inconnus sont créés, les doublons et les lignes illisibles sont signalés. Annulable.
- **Export de la liste des cues** (menu Fichier) : PDF à imprimer (⌘P) ou CSV pour un tableur, sans les types masqués.
- **Relier un fichier audio** : un morceau sans audio (créé par un import) affiche « Relier un fichier… ». Les fichiers des autres morceaux sont alors retrouvés d'après leur nom dans le même dossier.
- **Médias déplacés** : à l'ouverture d'un show, un média introuvable est cherché à côté du fichier du show et dans son dossier « Médias ». « Retrouver le fichier… » (menu ⋯ du morceau, ou bouton dans la vue centrale) corrige d'un coup les autres médias introuvables du même dossier.
- **Rassembler le show et ses médias** (menu Fichier) : copie le show et tous ses médias (audio et vidéo) dans un dossier, pour changer de poste.

### Affichage

- **Nouvelle waveform** : un seul gris, dessiné d'après la répartition des niveaux. Le corps du son est plein, les coups ressortent en pointes fines et estompées. Les médias sont redécodés une fois (nouveau format de waveform).
- **Pré-roll** : il n'apparaît plus dans la waveform. La tête de lecture attend au début du média, avec le temps de pré-roll restant affiché.
- **Page web sur ordinateur** : disposition de bureau, comme l'app (morceaux, waveform et prochaine cue, timecode et liste).

### Corrections

- **Micro-coupures du son** : un simple avertissement de la bibliothèque audio était pris pour une panne de l'interface, qui était alors fermée puis rouverte (coupure, et moteur bloqué environ 85 ms). De plus, l'interface principale ne saute plus dans le son quand le moteur est momentanément en retard.
- **Liste des cues** : l'édition du temps et du fondu ne s'affichait qu'au clic suivant, ailleurs dans la liste.
- **Barre du haut dans une fenêtre étroite** : le premier type de cue passait sous le nom du show et restait inaccessible ; les boutons défilent maintenant à partir du premier.

## 0.3.0

- **Page web en lecture seule** (Réglages > Page web) : choix de l'interface réseau et du port. Elle sert aux téléphones et aux autres postes. À l'arrivée, on choisit les cues à suivre : toutes, ou un type (vidéo, son, lumière…), plusieurs types pouvant se combiner ensuite. L'onglet « Cues » affiche le timecode, la prochaine cue en grand avec son compte à rebours et la liste filtrée. L'onglet « Waveform » montre le morceau avec ses cues. La page ne peut rien modifier et ne reçoit aucun chemin de fichier. La barre du haut indique le nombre de pages ouvertes.
- **Nouvelle icône** : un grand repère de cue posé sur une waveform, entre deux petits repères aux couleurs des types de cue.
- **Reculer / avancer** : symboles de retour et d'avance rapide, avec le saut écrit dessous (10f, 1s, 1f).
- **Timeline** : une cue ne se saisit plus que par sa tête. Toute la hauteur de la waveform sert à déplacer la tête de lecture, sans risque de déplacer une cue.
- **Barre de zoom** : curseur de redimensionnement sur les poignées, main (puis main fermée) pour déplacer la vue.
- **Barre de progression** : une poignée apparaît au survol et pendant le glisser.

## 0.2.0

- **Vidéo liée** : une vidéo (mp4, mov, webm) peut être liée à chaque morceau, depuis l'éditeur du morceau, le menu ⋯ ou en la déposant sous la timeline. Elle s'affiche à la place de la vue des cues, muette et calée sur la lecture, avec un décalage réglable en images et la prochaine cue en surimpression. Sans vidéo, la vue des cues reste comme avant.
- **Canaux du média** : lecture en stéréo, gauche seule ou droite seule (envoyée des deux côtés).
- **LTC enregistré** : un canal du média peut être déclaré comme piste de timecode. Il n'est plus joué, et le timecode du morceau (TC de départ et cadence, drop frame compris) peut être lu dans le fichier (« Source du timecode : LTC du média »). Lioro détecte le LTC présent sur un canal et propose de l'utiliser.
- **Transport** : début, reculer, lecture, avancer, retour au point de départ à la pause, boucle. Les boutons de morceau précédent / suivant sont retirés. Reculer / avancer sautent de 10 images (réglable), de 1 s avec Maj et de 1 image avec ⌘ (Ctrl sous Windows). L'icône affiche le saut en cours.
- **Lecture en boucle** du morceau.
- **Waveform** plus douce : enveloppe et niveau moyen lissés. Seuls les canaux joués sont dessinés (le canal LTC est exclu).
- Corrections : le bouton ⋯ des morceaux est centré dans son cadre et ne décale plus la ligne au survol. Les listes de l'éditeur de morceau ont la bonne taille de texte. Le bouton lecture respecte désormais le retour au point de départ à la pause.
- Les médias sont redécodés une fois au premier lancement de la 0.2 (nouveau format de waveform).

## 0.1.0

Première version.

- **Show** : liste de morceaux (ajout par bouton ou en déposant des fichiers, ordre par glisser), timecode de départ, cadence (24, 25, 29.97 DF, 30) et pré-roll par morceau. Fichier `.lioro` enregistré automatiquement, récents, ouverture par double-clic.
- **Cues** : types colorés modifiables, ajout en lecture (boutons ou touches 1 à 9) avec saisie du nom, déplacement sur la timeline calé sur l'image, liste modifiable (temps en TC, type, nom, fondu), prochaine cue en grand avec compte à rebours. Annuler / rétablir.
- **Timeline** : waveform, règle en timecode, zoom (molette, pincement, barre), suivi de la lecture.
- **Sortie audio** : jusqu'à 3 interfaces, routage canal par canal (morceau gauche / droite / mono, LTC, rien), 44,1 / 48 / 96 kHz, WASAPI / ASIO / DirectSound sous Windows. Volumes du morceau et du LTC.
- **Timecode** : LTC aligné à l'échantillon sur l'audio, Art-Net Timecode (interface, destination, port, Stream ID). En pause : arrêté ou figé. Décalage en images.
- Moteur audio dans un processus séparé, relancé automatiquement ; interfaces débranchées rouvertes d'elles-mêmes.
