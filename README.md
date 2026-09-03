# Inspecta

[한국어 문서](README.ko.md)

`@cp949/inspecta-react` is a React component for exploring and editing JSON and general JavaScript Document Values.

It displays scalar roots, `Map`, `Set`, `BigInt`, circular and shared References through one Document Path model. Consumer-defined value adapters extend presentation, navigation, editing, and copy behavior for domain values.

![Inspecta demo](arts/screenshot.png)

## Quick start

Requirements:

- Node.js `>=24`
- pnpm `11.23.0`
- React `18` or `19`

Install the package:

```sh
npm install @cp949/inspecta-react
```

Import the stylesheet explicitly:

```tsx
import Inspecta from "@cp949/inspecta-react";
import "@cp949/inspecta-react/index.css";

export function App() {
  return (
    <Inspecta
      value={{ name: "Kim", count: 1n }}
      copy={{ defaultFormat: "readable", allowAlternateFormat: true }}
    />
  );
}
```

Run the demo from the repository:

```sh
pnpm install
pnpm --filter web dev
```

Open [http://localhost:3000](http://localhost:3000). The demo's `EXAMPLES` tab contains Basic, Editing, Adapters, and Virtualization examples.

## Core behavior

`Inspecta` is controlled by `value`. It never mutates the original value. Editing produces an immutable replacement, and the consumer must publish `event.nextRoot`:

```tsx
const [value, setValue] = useState({ title: "draft" });

<Inspecta value={value} onChange={(event) => setValue(event.nextRoot)} />;
```

`onChange` accepts synchronous or asynchronous decisions:

```ts
(event, { signal }) => ChangeDecision | PromiseLike<ChangeDecision>;
```

Accepted changes do not update the viewer until the consumer supplies the new `value`. A structured rejection keeps the draft and reports an error at the origin path. Cancellation provides local lifecycle shutdown and an `AbortSignal`; it does not roll back already-started remote side effects. There is no timeout, automatic retry, queue, or optimistic update.

## Features

- Built-in values: JSON, scalar roots, `Map`, `Set`, `BigInt`, circular and shared References
- Immutable controlled editing and sync/async change transactions
- Consumer value adapters, custom codecs, and path-sensitive redaction
- `strict-json` and deterministic `readable` copy formats
- Selection, diagnostics, search, keyboard navigation, accessibility, SSR, and opt-in virtualization

## Workspace

```text
packages/
├── inspecta-react/      # public React package
├── eslint-config/       # shared ESLint configuration
└── typescript-config/   # shared TypeScript configuration
apps/
└── demo/                # interactive Next.js demo
```

## Development

```sh
pnpm install
pnpm dev
pnpm build
pnpm lint
pnpm check-types
pnpm test
```

Run one workspace only:

```sh
pnpm --filter @cp949/inspecta-react build
pnpm --filter @cp949/inspecta-react test
pnpm --filter web dev
```

## Documentation

- [Package guide](packages/inspecta-react/README.md) — public API and consumer examples
- [Demo guide](apps/demo/README.md) — demo structure and commands
- [Specifications](docs/specs/INDEX.md) — current value adapter, transaction, and virtualization contracts
- [Architecture decisions](docs/decisions/INDEX.md) — durable decisions and their rationale
- [Guides](docs/guide/INDEX.md) — state and recovery rules
- [Pitfalls](docs/pitfalls/INDEX.md) — implementation and verification warnings
- [Changelog](packages/inspecta-react/CHANGELOG.md)

## License

MIT
