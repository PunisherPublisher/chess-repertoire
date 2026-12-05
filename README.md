# Chess Repertoire

Build and practise your chess opening repertoire in the browser.

**Open the app:** https://punisherpublisher.github.io/chess-repertoire/

- Separate White and Black repertoire trees; several moves per position allowed.
- Lichess opening explorer statistics (blitz, rapid, classical) with an adjustable rating range.
- Chance of reaching each position, opening names, and arrows that show which popular
  opponent replies your repertoire covers (blue) and which it misses (red).
- Find good lines: scores each explorer move the way you'd play it — your best follow-ups on
  your turns, the opponent's replies weighed by how often they're played — so one strong line
  isn't dragged down by the weak ones. Small samples are discounted.
- Engine evaluations (Lichess cloud) for every explorer move, and ?! / ? / ?? marks on
  repertoire moves the engine finds clearly worse than its best move.
- Your games: below the explorer, how you scored from each position in your own Lichess
  games, and whether you actually played your repertoire move there.
- Map view: a diagram of every move in your repertoire, with folding, zoom and click-to-open.
  Thicker lines are the ones you'll meet more often; lines under 1% are faded; branches are
  sorted most common first. A Dead ends list shows where your lines stop, most common first.
- Transpositions: a ⇄ mark wherever the same position is reached by another move order,
  with links to the other lines and a button to copy moves saved there.
- Practice mode with spaced repetition: the app plays the opponent, you play your moves.
- Sign in with Google to save your repertoire and practice progress online and continue
  in any browser; log in with Lichess for the explorer.
- Works offline after the first visit and can be installed as an app
  (Edge/Chrome: the install icon in the address bar; phones: "Add to Home screen").

## Getting started

The explorer statistics come from Lichess, which needs a free personal token:
open Settings (⚙) in the app and follow the three steps there.

Your repertoire, practice progress and token are stored only in your own browser.
Use **Export** to save a backup file or to move your repertoire to another computer
or browser, and **Import** to load it there.

## Credits

- [chess.js](https://github.com/jhlywa/chess.js) (BSD 2-Clause), bundled in `lib/`.
- Opening statistics from the [Lichess opening explorer](https://lichess.org/analysis#explorer).
