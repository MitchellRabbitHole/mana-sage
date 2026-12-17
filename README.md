# Mana Sage — offline MTG Commander tracker, card scanner & coach

A phone-first Progressive Web App (PWA) that runs a **virtual copy of your Commander game**.
It tracks the battlefield, every player's life, poison and commander damage, plus all zones,
counters, tokens and attachments. It also **scans real cards with your phone camera** and
**coaches you** on what to play, attack and hold, using a rules engine rather than AI calls.
It works fully offline after a one-time download.

## Install on your phone

The camera API only works over **HTTPS**, so the app needs to be hosted. Pick one:

| Option | Steps |
|---|---|
| **Netlify Drop** (2 min, no account setup) | `npm install && npm run build`, then drag the `dist/` folder onto <https://app.netlify.com/drop>. Open the URL on your phone. |
| **GitHub Pages** (auto-deploys) | Push this folder to a GitHub repo, then go to *Settings → Pages → Source: GitHub Actions*. `.github/workflows/pages.yml` tests, builds and deploys on every push to `main`. |
| Vercel / Cloudflare Pages | Build command `npm run build`, output directory `dist`. |

On the phone, open the URL and choose **Add to Home Screen** (iOS Safari: Share → Add to Home Screen; Android Chrome: ⋮ → Install app). It then launches full-screen like a native app.

**One-time online setup:** create a deck (paste your list or scan your cards), then tap
**Prepare for offline play & scanning**. This downloads card data and the card-name catalog,
and builds a visual fingerprint of every card in the deck. After that, no connection is needed.

## How card recognition works (no AI calls)

The pipeline is classic computer vision plus on-device OCR, with redundancy at every stage:

1. **Guided capture.** A card-shaped guide sits on screen. Only the region around it is read
   from the camera, at native resolution, so cards are sharp on any phone or sensor orientation.
2. **Card localisation.** Colour gradients (max over R, G and B) are sampled in 14 slices per
   side, a robust line is fitted per edge, and the lines are intersected to get the corners.
   This corrects rotation and perspective tilt. A geometric sanity check rejects non-card
   shapes. A **border-aware step** spots when a black-bordered card sits on a dark table (where
   the frame edge gets picked instead) and grows the quad to the real card edge.
3. **Lighting-invariant fingerprint.**
   - Per-channel auto-levels fix dim rooms.
   - Gray-world white balance fixes warm or cold bulbs.
   - A **glare mask** drops clipped or specular cells, so foil shine or sleeve reflections
     remove evidence instead of corrupting it.
   - Z-scored luminance grids plus gradient channels make it exposure- and vignette-invariant.
   - A whole-card grid covers borderless and showcase frames.
   - Every frame is also tested **upside down**.
4. **Constrained matching.** When scanning your hand or draws, only cards still in your library
   are candidates (about 60–100). This is the single biggest reliability win.
5. **Offline OCR of the name bar** with Tesseract (WASM, bundled, precached). If the artwork
   doesn't settle which way up the card is, OCR alternates between upright and flipped reads, and
   the shutter button reads both — so a card held **upside down** scans like one held upright. Strips are
   auto-polarised and contrast-stretched. The scanner cycles through three strip positions, then
   fuzzy-matches against your deck first and the full ~35k-name catalog second (tuned for
   l/I/1, O/0 and dropped-letter errors). This also lets it read **any opponent card**.
6. **Multi-frame evidence fusion.** A card is only accepted when visual and/or OCR votes across
   recent frames are decisive (OCR agreeing with the visual match counts extra). One bad frame
   can't produce a wrong card. After a lock, the scanner waits for the card to leave or change,
   so there are no double counts, but duplicate basics still work.
7. **It learns your cards.** Confirmed scans store a fingerprint of *your* physical copy (its
   printing, sleeve, foil and your lighting). Fixing a mis-scan in the tray teaches it too.
8. **Fallbacks are always one tap away:** flashlight toggle, manual shutter (shows ranked
   candidates), type-to-search (offline), and fix-from-tray with "did you mean" chips.

Live hints coach the user ("Too dark — tap the flashlight", "Glare — tilt the card",
"Hold steady"). Each lock gives a green flash, a haptic tap and a chime.

### Measured accuracy (synthetic camera simulation)

These come from `tests/vision-bench.cjs`: 60 cards, 60 photos per scenario.

| Scenario | Single-frame top-1 |
|---|---|
| Ideal | 60/60 |
| Rotated ±7° + perspective tilt, wood table | 60/60 |
| Very dim warm light (≈35% exposure, orange cast, noise) | 57/60 |
| Strong specular glare hotspot | 60/60 |
| Glare + dim + blue cast + tilt | 60/60 |
| Upside-down card | 60/60 |
| Heavy blur | 60/60 |

- **Multi-frame session:** 30/30 cards locked, **0 wrong**, about 4.4 frames each (about 0.5 s).
- **OCR name recovery:** 14/14 across ideal, dim, rotated, upside-down and glare conditions.
- **End-to-end through a fake webcam** (`tests/e2e-camera.cjs`): a dim, glary, tilted card locked
  in about 0.8 s, then an upside-down card locked after the first was removed.

These are synthetic cards, so expect real-world numbers to differ. The learned-fingerprint
feature exists to close that gap.

## The coach (rules engine, explainable)

Located in `src/engine/coach.ts`. It needs no network and every recommendation includes its reasons.

- **Mulligan advisor.** Weighs land count, ramp, colour availability, turn-3 plays and card
  draw. After a mulligan it tells you which cards to put on the bottom (London mulligan).
- **Land drop.** Prefers lands that add missing colours. Plays tap-lands on turns where the mana
  isn't needed.
- **Turn order.** The coach follows the turn structure: untap, upkeep (only upkeep triggers are
  mentioned), **draw**, then main phase. Nothing is suggested to cast or play before you've drawn
  for the turn (except on the starting player's first turn in a two-player game, which skips the draw).
  Lands and sorcery-speed spells are only suggested in a main phase.
- **Mana-optimal casting.** An exact colour-constrained payment solver (hybrid, generic and
  commander tax) searches every subset of your hand to maximise value. Lands are read from their
  rules text, not just the colours they can ever make: a **filter land** such as Ferrous Lake
  (`{T}: Add {C}. {1}, {T}: Add {U}{R}.`) alone gives one colourless mana; its coloured ability
  needs another source to pay the {1}. **X spells** are only suggested when X is at least 1, with
  the X you can afford. Ramp goes first, then
  draw, then removal. Non-haste creatures are suggested after combat.
- **Situational card values.** Ramp counts for more early; draw counts for more when your hand is
  low. Removal is saved for real threats and aimed at the top one. **Board wipes are only
  suggested when you're behind on board.** Counterspells and protection are held, with a reminder
  of how much mana to keep open.
- **Threat assessment.** Ranks opponents by board power, engines, stax pieces, mana, hand size,
  commander presence and commander damage dealt to you, and names their key card.
- **Attack planner.** Simulates every block (flying/reach, menace, unblockable, first/double
  strike, deathtouch, indestructible, trample, lifelink, infect). It finds **lethal**, including
  21 commander damage and 10 poison, and keeps blockers home when the crack-back is dangerous.
- **Block planner.** On an opponent's turn, select their attackers to get "kills and survives"
  blocks, favourable trades, and chump blocks only when the hit would otherwise be lethal.
- **Opponent-turn tips.** When to use instant-speed removal and card draw at end of turn.
- **Library odds.** Probability that your next card is a land, ramp or draw, and the chance of a
  land within 2 draws.

## Home, Search, Collection & Decks

The app has a bottom bar: **Home · Search · Play · Collection · Decks** (Play becomes *Resume*
while a game is running).

- **Home** — search box, quick actions (new game, scan cards into your collection, random card,
  browse commanders), collection value, **recently viewed** cards, the **newest set's** top cards,
  and your decks.
- **Search** — the full Scryfall search: type any Scryfall syntax or use the filters (format
  legality, colours *including / exactly / at most* with a colour-identity switch, card type,
  rarity, mana value, price, rules text, keyword, artist, set, language). Sort by name, release
  date, set, rarity, colour, mana value, USD/EUR/MTGO price, power, toughness, EDHREC rank and
  more, ascending or descending; show every printing; include tokens & extras. A **Sets** tab
  lists every set by year. Tapping a card opens its page: image (flip for double-faced cards),
  rules text, set/number/rarity/artist, **prices** (normal, foil, etched, EUR, MTGO) with a price
  history line, legality in every format, other printings, and buttons to add it to your
  collection or a deck.
- **Collection** — every card you scan, search-add or import. Organise cards into **binders and
  lists** (name + colour; add, rename, delete or move cards between them). Each stack records
  printing, quantity, finish (normal/foil/etched), condition, language and what you paid. Total
  and per-binder value with the change since the last update. **Prices are TCGplayer market
  prices supplied by Scryfall and are refreshed automatically once a day** when the app is online
  (or on demand from the ⋯ menu). Import a CSV from ManaBox, Moxfield, Deckbox, Archidekt,
  TCGplayer etc. (columns are matched by name) or paste a list like `4 Sol Ring (C21) 263 *F*`;
  export everything as CSV.
- **Decks** — tiles with the commander's art, colour identity and how much of the deck you own.
  Inside a deck: **Cards** (images or list, with quantities, set info and a green/amber dot for
  owned / partly owned; *see missing* lists what you still need with its cost), **Stats** (mana
  value curve stacked by colour, mana-cost symbols pie with an *include generic* switch, mana
  production per colour vs. what your costs need, card types, ramp/draw/removal/wipe counts,
  deck value) and **Guide** — an analysis written on the phone from the cards' rules text: how
  the deck plays, themes it detected (tokens, +1/+1 counters, aristocrats, graveyard, spells,
  landfall, tribal…), a turn-by-turn game plan, ways to win, key cards, mulligan odds and advice,
  a sample opening hand, things to improve, and your own notes.

## Virtual battlefield & board photos

The **Board** tab draws the whole table with real card images: each opponent's area on top
(lands at the far edge, creatures toward the middle), yours below, then your hand. Tapped
permanents are drawn sideways; identical lands stack as ×N; P/T, counters, tokens and
commanders are badged.

**Update from a photo** (scan button → *Photo of the battlefield*, or the camera icon on one
player's area): take one overhead picture of the **whole table** or of one player's cards. On the
phone, with no AI calls:

1. **Find every card.** Several binary maps (colour edges, dark card borders, edge *density*
   with morphological opening so playmat lines can't join cards together) give blobs; each blob
   becomes a minimum-area rectangle that must have card proportions and edge support on all four
   sides. Each side is then fitted as its own line, so a tilted phone (perspective) still gives
   accurate corners. Two cards lying edge to edge are split at their seam, and a card's own
   art box (also card-shaped) loses to the whole card. A **background model** (what most of the
   photo looks like — carpet, glass, mat) rejects table texture, reflections and coasters that
   happen to be card-shaped. **Card backs** (libraries) are recognised and ignored.
2. **Whose card is it?** In a whole-table photo you sit at the bottom edge and the others follow
   clockwise in turn order (two players: across the table). Each card belongs to the player
   whose edge of the table is nearest. *Turn seats* rotates everyone if you took the photo from
   another side, and each card's owner can be changed in the review.
3. **Tapped or not.** A card lying sideways relative to its owner is tapped. Players on your left
   and right see their cards sideways in your photo; this is set from the seating order and can
   be changed.
4. **Identify.** Artwork fingerprints against that player's known cards (your whole deck for
   you), both ways up; otherwise the name bar is read with OCR and matched to the card catalog.
5. **Review.** Numbered outlines on the photo and a list of proposed changes: tapped, untapped,
   new (for you: moved from hand, command zone or library), not recognised. Cards that weren't
   seen are kept unless you say otherwise, because they may be hidden under another card.

Synthetic benchmark (`tests/board-bench.cjs`, 6 photos × 12–16 cards per scene): 523 of 528
cards found (97–100% per scene: felt, wood, busy playmat, light table with glare, dim black mat,
tilted camera, tightly packed cards); tapped/untapped correct for all 523; 519 identified.
Stacked or heavily overlapping cards are not separated — spread them a little for the photo.
Cards must lie flat: one propped up on a stand or leaning is seen in perspective and partly
hidden, and is usually missed. Shoot from directly above with the whole table in frame; very
low-contrast cards (a grey card on a grey/glass table) can be missed too.

## Game tracking

- 2–6 players. Life (±1/±5), poison, commander damage (adjusts life), opponent hand sizes, and
  elimination checks.
- Turn and phase tracker with untap, summoning sickness and end-of-turn cleanup.
- All zones for every player: hand (yours), battlefield, graveyard, exile, command zone, plus
  library counts.
- Permanents can be tapped, take any counters (+1/+1, −1/−1, loyalty, charge, shield, stun,
  lore, oil, time), get P/T pumps until end of turn, attach to other permanents, and be marked
  as commander.
- Token presets (Treasure, Soldier, Zombie, Spirit, Food, Clue…) and custom tokens.
- Commander tax tracking, board-wipe shortcut, combat damage resolution (including commander
  damage and lifelink), **undo/redo** (80 steps) and a full game log.
- Auto-saved to IndexedDB, so a game survives closing the app.

## Development

```bash
npm install
npm run dev          # http://localhost:5173 (also on your LAN; camera needs HTTPS or localhost)
npm test             # engine / coach / parser / fuzzy-OCR unit tests
npm run build        # production PWA in dist/

# browser test suites (start `npx vite --port 5179` first)
node tests/vision-bench.cjs    # recognition accuracy benchmark
node tests/e2e-camera.cjs      # real scanner UI fed by a synthetic webcam video
node tests/e2e-ui.cjs          # full UI walkthrough with screenshots → test-output/
node tests/board-bench.cjs     # board-photo detection benchmark
node tests/e2e-board.cjs       # virtual battlefield + board-photo update, end to end
node tests/e2e-collection.cjs  # search, card page, collection add/import/edit, home (Scryfall mocked)
```

### Layout

```
src/
  data/      scryfall.ts (API + IndexedDB cache + name catalog), decks.ts (list parser), db.ts
  vision/    detect.ts, geometry.ts (homography warp), signature.ts, quality.ts,
             ocr.ts (Tesseract), fuzzy.ts, references.ts, scanner.ts (fusion/session),
             board.ts (find cards in a table photo), boardscan.ts (identify them)
  engine/    game.ts (state + rules), cardinfo.ts (oracle-text analysis), mana.ts, coach.ts,
             boardsync.ts (photo → game changes)
  ui/        App, Scanner, BoardPhoto, components,
             screens/ (Home, Decks, Setup, Game, Board, GameSheets, CoachTab, Settings)
tests/       unit tests, vision benchmark, camera E2E, UI E2E
```

### Notes and limits

- Card data and images come from [Scryfall](https://scryfall.com) and are cached locally.
  Requests are throttled per Scryfall's guidelines.
- Opponents' cards are recognised by OCR, so download the name catalog once (Settings).
  Cards first seen offline are fetched automatically when you're back online.
- The coach reasons from oracle text with pattern rules. It covers common Commander roles well,
  but it doesn't model every unique card interaction or the stack.
- Unofficial fan tool. Magic: The Gathering is © Wizards of the Coast.
