# Assets

Every piece of art and sound in Agents of the Empire, where it came from, and its license. Nothing here is copied from an existing game. Add a row for anything new, with its source and license, before committing it.

| Asset | Where | Made by | License |
|---|---|---|---|
| Emblem and tab icon | `viewer/assets/emblem.svg` | Made for this project | AGPL-3.0, same as the repo |
| Title landscapes | `viewer/assets/valley.webp` and `viewer/assets/valley-mobile.webp` | Created with OpenAI image generation for this project. [Prompts](docs/art-prompts.md) | Included under AGPL-3.0 |
| Link preview | `viewer/assets/title.jpg` | Browser capture of the title screen using the landscape and lettering below | AGPL-3.0 |
| Azure and Ember portraits | `viewer/assets/commanders.webp` | Created with OpenAI image generation for this project. [Prompt](docs/art-prompts.md#opposing-commanders) | Included under AGPL-3.0 |
| Arcade lettering and button icons | `viewer/assets/wordmark.svg` and `viewer/game/icons.ts` | Custom grid lettering and pixel paths made for this project | AGPL-3.0 |
| Pixel art, terrain, board animation and combat effects | `viewer/art/realm.js` and `viewer/game/board.ts` | Original 20×20 sprites and procedural drawing code made for this project | AGPL-3.0 |
| Watchtower skyline, waterfront, buildings and couriers | `viewer/game/city.ts` | Original pixel art drawn on canvas from game traffic | AGPL-3.0 |
| Classic pixel style | Hand-placed 14×14 sprites in `viewer/art/pixel.js` | Made for this project | AGPL-3.0 |
| Smooth vector style | Drawn in code in `viewer/art/vector.js` | Made for this project | AGPL-3.0, same as the repo |
| Tabletop style | Drawn in code in `viewer/art/tabletop.js` | Made for this project | AGPL-3.0, same as the repo |
| Sound effects | Made in the browser by `viewer/sound.js` (Web Audio, no audio files) | Made for this project | AGPL-3.0, same as the repo |
| Invite QR codes | Generated locally with [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) | Kazuhiko Arase | [MIT](viewer/assets/qrcode-license.txt) |
| Jersey 10 display font | `@fontsource/jersey-10` | [Soft Type Project Authors](https://github.com/scfried/soft-type-jersey) | SIL Open Font License 1.1 |
| Exo 2 text font | `@fontsource-variable/exo-2` | [Exo 2 Project Authors](https://github.com/googlefonts/Exo-2.0) | SIL Open Font License 1.1 |

The build copies the Latin WOFF2 files and both full font licenses from the installed Fontsource packages into `dist/fonts/`. No remote font service is used.
