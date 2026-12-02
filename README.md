# Algorithmic Art Gallery

Generate art from space-filling curves, growth rules and seeds. The same settings always plot the same image, so a piece can be saved, shared as a link and plotted again exactly.

![The generator with a finished Magma Field plot](docs/generator.png)

Live at [art.jonathanrreed.com](https://art.jonathanrreed.com). Inspired by a [Corridor Crew video](https://www.youtube.com/watch?v=SxsN6FRXMWQ) about art that tricks your eyes into seeing color.

## Exports

- **Color field:** PNG at 4096 × 4096. The plotted pixels are scaled up by a whole number, so a 128 px plot becomes 32 px squares and matches the preview cell for cell. Plot sizes that do not divide 4096 come out slightly smaller, for example 4032 px for a 192 px plot. The PDF holds the same image, compressed.
- **Line trace:** PNG re-plotted at 4096 × 4096 on a transparent background. The PDF draws the line as vector paths.
- **AllRGB:** PNG at 4096 × 4096 with every RGB color exactly once.

Each export comes as a **plate** (the art on a paper sheet with its full recipe in a title block) or **image only**. **Copy recipe link** gives a URL that plots the same piece for anyone who opens it.

## Run locally

Requires Node.js 24 (see `.node-version`) and Bun 1.4.4.

```sh
bun install
bun run dev
```

Open the URL Astro prints, usually `http://localhost:4321`.

## Check and build

```sh
bun run check
bun run build
```

Astro, React and Tailwind CSS, with the plotting in a Web Worker. The output is static. Settings and saved pieces stay in browser storage. There is no account or backend.

## License

Code is MIT, see [LICENSE](LICENSE). The PDF fonts in `public/fonts` (IBM Plex Mono, and a static 480 weight instance of Fraunces) are under the SIL Open Font License.
