# Fonts

Local font subsets copied verbatim from `hirsel-site/site/fonts` so Home renders
offline with no remote requests. Both files are licensed under the SIL Open Font
License 1.1 (https://openfontlicense.org/open-font-license-official-text/).

- `archivo-black-latin.woff2`: Archivo Black 1.006 (`ArchivoBlack-Regular.ttf`),
  display face (`font-weight: 400`).
  Copyright 2017 The Archivo Black Project Authors
  (https://github.com/Omnibus-Type/ArchivoBlack).
- `inter-latin.woff2`: Inter 4.001 (`Inter[opsz,wght].ttf`, `opsz` pinned at 14,
  variable `wght` axis used across `400 600`), UI text face.
  Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter).

Both files preserve their upstream OpenType `name` table copyright and license
metadata and cover printable ASCII, U+00A0, typographic punctuation, arrows
(`← ↑ → ↓ ↗ ↳ ⌘`), and common mathematical marks. Metadata and the loading ram
use the platform monospace stack rather than a bundled monospace face.
