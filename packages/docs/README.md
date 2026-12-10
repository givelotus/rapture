# Application and CashWeb Documentation (`@frank/docs`)

This workspace contains the application and CashWeb documentation, powered by [VitePress](https://vitepress.dev/) with Mermaid and KaTeX. It uses the same `APP_BRAND` profile as the app. Frank is the default, and the public marketing image selects Rapture.

## Getting Started

```bash
# Install dependencies from monorepo root
yarn install

# Run local development server with hot module reloading
APP_BRAND=rapture yarn docs:dev
# or
yarn --cwd packages/docs dev

# Build static docs for the selected brand to packages/docs/.vitepress/dist
yarn docs:build

# Preview production build locally
yarn docs:preview
```

## Structure

- `.vitepress/config.ts`: Main navigation, sidebar structure, search config, and Markdown plugins.
- `.vitepress/theme/`: Custom theme extensions, KaTeX CSS inclusion, and custom styles.
- `index.md`: Portal homepage.
- `protocol/`: Protocol architecture and visualizer pages.
- `cbor/`: Deterministic CBOR v1 documentation and CDDL schemas.
- `architecture/`: Backend and clustering specifications.
- `sdks/`: TypeScript and Rust SDK documentation.
