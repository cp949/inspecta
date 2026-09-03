"use client";

import {
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import Inspecta, {
  useJsonSearch,
  type InspectaHandle,
} from "@cp949/inspecta-react";
import "@cp949/inspecta-react/index.css";
import {
  ASYNC_DEMO_DELAY_MS,
  createDemoChangeHandler,
  type ChangeMode,
} from "./changeHandler";
import { Icon, type IconName } from "./components/Icon";
import { NavButton, SectionHeader } from "./components/nav";
import {
  ColorControl,
  Metric,
  RangeControl,
  Toggle,
} from "./components/controls";
import {
  createAdapterSample,
  createDemoSamples,
  createVirtualSample,
  demoAdapters,
} from "./demoCatalog";
import { AST_EXPLORER_DEFAULT_SOURCE, astAdapters } from "./astAdapter";
import { parse as parseAst } from "acorn";
import styles from "./page.module.css";

type DemoKey =
  | "workspace"
  | "adapters"
  | "search"
  | "style"
  | "virtualization"
  | "example-basic"
  | "example-editing"
  | "example-adapters"
  | "example-virtualization"
  | "advanced-ast";
type SampleKey = keyof ReturnType<typeof createDemoSamples>;
const THEMES = [
  "inspecta-default",
  "monokai",
  "ocean",
  "solarized",
  "twilight",
] as const;
const WORKSPACE_ITEM: { key: DemoKey; label: string; icon: IconName } = {
  key: "workspace",
  label: "Workspace",
  icon: "braces",
};
const SCENARIO_ITEMS: readonly {
  key: DemoKey;
  label: string;
  icon: IconName;
}[] = [
  { key: "adapters", label: "Adapters", icon: "spark" },
  { key: "search", label: "Search", icon: "search" },
  { key: "style", label: "Style Lab", icon: "palette" },
  { key: "virtualization", label: "Virtual", icon: "layers" },
];
const EXAMPLE_ITEMS: readonly {
  key: DemoKey;
  label: string;
  icon: IconName;
  ariaLabel: string;
}[] = [
  {
    key: "example-basic",
    label: "Basic",
    icon: "code",
    ariaLabel: "Basic example",
  },
  {
    key: "example-editing",
    label: "Editing",
    icon: "pencil",
    ariaLabel: "Editing example",
  },
  {
    key: "example-adapters",
    label: "Adapters",
    icon: "spark",
    ariaLabel: "Adapters example",
  },
  {
    key: "example-virtualization",
    label: "Virtualization",
    icon: "layers",
    ariaLabel: "Virtualization example",
  },
];
const ADVANCED_ITEMS: readonly {
  key: DemoKey;
  label: string;
  icon: IconName;
}[] = [{ key: "advanced-ast", label: "AST Explorer", icon: "code" }];
const NAV_ITEMS: readonly { key: DemoKey; label: string; icon: IconName }[] = [
  WORKSPACE_ITEM,
  ...SCENARIO_ITEMS,
  ...EXAMPLE_ITEMS,
  ...ADVANCED_ITEMS,
];
const EXAMPLE_BASIC_VALUE = {
  name: "ohlab",
  active: true,
  roles: ["admin", "editor"],
};
const EXAMPLE_EDITING_INITIAL_VALUE = { message: "world" };

export default function Home() {
  const samples = useMemo(() => createDemoSamples(), []);
  const [active, setActive] = useState<DemoKey>("workspace");
  const [sampleKey, setSampleKey] = useState<SampleKey>("nested");
  const [value, setValue] = useState<unknown>(samples.nested);
  const [theme, setTheme] =
    useState<(typeof THEMES)[number]>("inspecta-default");
  const [changeMode, setChangeMode] = useState<ChangeMode>("sync");
  const [collapsed, setCollapsed] = useState(false);
  const [displayDataTypes, setDisplayDataTypes] = useState(true);
  const [displayObjectSize, setDisplayObjectSize] = useState(true);
  const [quotesOnKeys, setQuotesOnKeys] = useState(true);
  const [copyNotice, setCopyNotice] = useState(
    "Select a node to copy its value.",
  );
  const [selectionNotice, setSelectionNotice] = useState("No selection yet");
  const [query, setQuery] = useState("");
  const [accent, setAccent] = useState("#7c5cff");
  const [canvas, setCanvas] = useState("#ffffff");
  const [radius, setRadius] = useState(16);
  const [padding, setPadding] = useState(20);
  const [exampleEditingValue, setExampleEditingValue] = useState(
    EXAMPLE_EDITING_INITIAL_VALUE,
  );
  const [astSource, setAstSource] = useState(AST_EXPLORER_DEFAULT_SOURCE);
  const [astValue, setAstValue] = useState<unknown>(() =>
    parseAst(AST_EXPLORER_DEFAULT_SOURCE, {
      ecmaVersion: "latest",
      sourceType: "module",
    }),
  );
  const [astError, setAstError] = useState<string | null>(null);
  const searchRef = useRef<InspectaHandle>(null);
  const virtualValue = useMemo(() => createVirtualSample(), []);
  const exampleAdapterValue = useMemo(() => createAdapterSample(), []);
  const search = useJsonSearch(value, undefined, searchRef, query, {
    fields: ["key", "value"],
  });
  const handleChange = createDemoChangeHandler({ mode: changeMode, setValue });
  const customStyle = {
    backgroundColor: canvas,
    border: `1px solid ${accent}`,
    borderRadius: `${radius}px`,
    padding: `${padding}px`,
  } as CSSProperties;
  const handleSampleChange = (key: SampleKey) => {
    setSampleKey(key);
    setValue(samples[key]);
  };
  const handleAstSourceChange = (source: string) => {
    setAstSource(source);
    try {
      const nextAst = parseAst(source, {
        ecmaVersion: "latest",
        sourceType: "module",
      });
      setAstValue(nextAst);
      setAstError(null);
    } catch (error) {
      setAstError(error instanceof Error ? error.message : String(error));
    }
  };

  const renderViewer = (
    content: ReactNode,
    options?: { style?: CSSProperties; className?: string },
  ) => (
    <div
      className={`${styles.viewer} ${options?.className ?? ""}`}
      style={options?.style}
    >
      {content}
    </div>
  );

  return (
    <main className={styles.shell}>
      <aside className={styles.sidebar}>
        <div className={styles.brand}>
          <span className={styles.brandMark}>
            <Icon name="braces" size={21} />
          </span>
          <span className={styles.brandName}>
            inspecta<span className={styles.brandDot}>.</span>
          </span>
        </div>
        <p className={styles.sidebarCaption}>Interactive document workspace</p>
        <nav className={styles.sidebarNav} aria-label="Demo sections">
          <span className={styles.navLabel}>WORKSPACE</span>
          <NavButton
            item={WORKSPACE_ITEM}
            active={active}
            onSelect={setActive}
          />
          <span className={styles.navLabel}>SCENARIOS</span>
          {SCENARIO_ITEMS.map((item) => (
            <NavButton
              key={item.key}
              item={item}
              active={active}
              onSelect={setActive}
            />
          ))}
          <span className={styles.navLabel}>EXAMPLES</span>
          {EXAMPLE_ITEMS.map((item) => (
            <NavButton
              key={item.key}
              item={item}
              active={active}
              onSelect={setActive}
            />
          ))}
          <span className={styles.navLabel}>ADVANCED</span>
          {ADVANCED_ITEMS.map((item) => (
            <NavButton
              key={item.key}
              item={item}
              active={active}
              onSelect={setActive}
            />
          ))}
        </nav>
        <div className={styles.sidebarFooter}>
          <span className={styles.liveDot} />{" "}
          <span className={styles.liveLabel}>Live playground</span>
          <span className={styles.version}>v0.1</span>
        </div>
      </aside>

      <div className={styles.content}>
        <header className={styles.topbar}>
          <div>
            <p className={styles.breadcrumb}>
              PLAYGROUND <span>/</span>{" "}
              {NAV_ITEMS.find(
                (item) => item.key === active,
              )?.label.toUpperCase()}
            </p>
            <h1>Explore the data.</h1>
          </div>
          <a
            className={styles.githubButton}
            href="https://github.com"
            target="_blank"
            rel="noreferrer"
            aria-label="Open repository"
          >
            GitHub <Icon name="arrow" size={15} />
          </a>
        </header>

        {active === "workspace" && (
          <section className={styles.panel}>
            <SectionHeader
              eyebrow="01 / WORKSPACE"
              title="Browse, edit, and copy — together."
              description="One Inspecta instance: expand any node, edit values in place with immutable replacement transactions, copy readable or strict JSON, and switch themes live."
            />
            <div className={styles.toolbar}>
              <label className={styles.field}>
                Sample
                <select
                  value={sampleKey}
                  onChange={(event) =>
                    handleSampleChange(event.target.value as SampleKey)
                  }
                >
                  {(Object.keys(samples) as SampleKey[]).map((key) => (
                    <option key={key} value={key}>
                      {key}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                Theme
                <select
                  value={theme}
                  onChange={(event) =>
                    setTheme(event.target.value as (typeof THEMES)[number])
                  }
                >
                  {THEMES.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                Transaction
                <select
                  value={changeMode}
                  onChange={(event) =>
                    setChangeMode(event.target.value as ChangeMode)
                  }
                >
                  <option value="sync">Sync accept</option>
                  <option value="async-accept">Async accept</option>
                  <option value="async-reject">Async reject</option>
                </select>
              </label>
              <Toggle
                label="Collapse"
                checked={collapsed}
                onChange={setCollapsed}
              />
              <Toggle
                label="Types"
                checked={displayDataTypes}
                onChange={setDisplayDataTypes}
              />
              <Toggle
                label="Sizes"
                checked={displayObjectSize}
                onChange={setDisplayObjectSize}
              />
              <Toggle
                label="Quotes"
                checked={quotesOnKeys}
                onChange={setQuotesOnKeys}
              />
              <span className={styles.inlineNote}>
                {ASYNC_DEMO_DELAY_MS}ms local delay · AbortSignal
              </span>
            </div>
            {renderViewer(
              <Inspecta
                value={value}
                theme={theme}
                collapsed={collapsed}
                displayDataTypes={displayDataTypes}
                displayObjectSize={displayObjectSize}
                quotesOnKeys={quotesOnKeys}
                onChange={handleChange}
                validationMessage="Demo transaction rejected this change."
                copy={{
                  defaultFormat: "readable",
                  allowAlternateFormat: true,
                  onCopy: (result) =>
                    setCopyNotice(
                      result.ok
                        ? `${result.format}: ${result.text}`
                        : `${result.code}: ${result.message}`,
                    ),
                }}
              />,
            )}
            <div className={styles.eventCard}>
              <Icon name="check" size={16} />
              <span>{copyNotice}</span>
            </div>
            <pre className={styles.code}>
              <span>theme</span>
              {`="${theme}"`}
            </pre>
            <pre className={styles.code}>
              <span>onChange</span>
              {`={(event) => applyTransaction(event)} // accept/reject an immutable replace transaction`}
            </pre>
            <pre className={styles.code}>
              <span>copy</span>
              {`={{ defaultFormat: "readable", allowAlternateFormat: true, onCopy: (result) => ... }}`}
            </pre>
          </section>
        )}

        {active === "adapters" && (
          <section className={styles.panel}>
            <SectionHeader
              eyebrow="02 / VALUE ADAPTERS"
              title="Make custom values feel native."
              description="Adapters add semantic presentation, editing, strict JSON, and privacy rules to your own domain types."
            />
            {renderViewer(
              <Inspecta
                value={createAdapterSample()}
                adapters={demoAdapters}
                onSelect={(event) =>
                  setSelectionNotice(
                    `${event.adapterId} · raw ${event.raw.available ? "available" : "hidden"}`,
                  )
                }
              />,
            )}
            <div className={styles.eventCard}>
              <Icon name="spark" size={16} />
              <span>{selectionNotice}</span>
            </div>
            <pre className={styles.code}>
              <span>adapters</span>
              {`={demoAdapters} // per-domain-type display/edit/strict JSON/privacy rules`}
            </pre>
          </section>
        )}

        {active === "search" && (
          <section className={styles.panel}>
            <SectionHeader
              eyebrow="03 / HEADLESS SEARCH"
              title="Find anything, instantly."
              description="The hook owns matching and path navigation. You own the input, result count, and surrounding experience."
            />
            <div className={styles.searchBar}>
              <Icon name="search" size={17} />
              <input
                aria-label="JSON search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search keys and values"
              />
              <span className={styles.resultCount}>
                {search.matches.length
                  ? `${search.currentIndex + 1} / ${search.matches.length}`
                  : "0 / 0"}
              </span>
              <button
                type="button"
                className={styles.iconButton}
                onClick={search.previous}
                title="Previous result"
                aria-label="Previous result"
              >
                ←
              </button>
              <button
                type="button"
                className={styles.iconButton}
                onClick={search.next}
                title="Next result"
                aria-label="Next result"
              >
                →
              </button>
            </div>
            {renderViewer(<Inspecta ref={searchRef} value={value} />)}
          </section>
        )}

        {active === "style" && (
          <section className={styles.panel}>
            <SectionHeader
              eyebrow="04 / STYLE LAB"
              title="Shape it to your product."
              description="Inspecta is designed to sit inside your design system. Change the container surface, accent, radius, and density live."
            />
            <div className={styles.styleGrid}>
              <div className={styles.styleControls}>
                <ColorControl
                  label="Accent"
                  value={accent}
                  onChange={setAccent}
                />
                <ColorControl
                  label="Surface"
                  value={canvas}
                  onChange={setCanvas}
                />
                <RangeControl
                  label="Radius"
                  value={radius}
                  min={0}
                  max={32}
                  onChange={setRadius}
                  suffix="px"
                />
                <RangeControl
                  label="Density"
                  value={padding}
                  min={8}
                  max={36}
                  onChange={setPadding}
                  suffix="px"
                />
                <div className={styles.swatches}>
                  <button
                    type="button"
                    title="Violet"
                    aria-label="Set violet accent"
                    onClick={() => setAccent("#7c5cff")}
                    style={{ background: "#7c5cff" }}
                  />
                  <button
                    type="button"
                    title="Mint"
                    aria-label="Set mint accent"
                    onClick={() => setAccent("#0ea889")}
                    style={{ background: "#0ea889" }}
                  />
                  <button
                    type="button"
                    title="Coral"
                    aria-label="Set coral accent"
                    onClick={() => setAccent("#e56b5d")}
                    style={{ background: "#e56b5d" }}
                  />
                </div>
              </div>
              <div className={styles.stylePreview}>
                <div className={styles.previewLabel}>
                  <span>LIVE PREVIEW</span>
                  <code>style</code>
                </div>
                {renderViewer(
                  <Inspecta
                    value={samples.nested}
                    theme="inspecta-default"
                    style={customStyle}
                  />,
                  { className: styles.previewViewer },
                )}
              </div>
            </div>
            <pre className={styles.code}>
              <span>style</span>
              {`={{ backgroundColor: "${canvas}", borderRadius: "${radius}px", padding: "${padding}px" }}`}
            </pre>
          </section>
        )}

        {active === "virtualization" && (
          <section className={styles.panel}>
            <SectionHeader
              eyebrow="05 / VIRTUALIZATION"
              title="100,000 rows. Still responsive."
              description="A bounded viewport keeps the DOM small while keyboard navigation and offscreen focus remain intact."
            />
            {renderViewer(
              <Inspecta
                value={virtualValue}
                virtualization={{ height: 420 }}
              />,
            )}
            <div className={styles.metricRow}>
              <Metric value="100k" label="rows" />
              <Metric value="420px" label="viewport" />
              <Metric value="O(1)" label="indexed access" />
            </div>
          </section>
        )}

        {active === "example-basic" && (
          <section className={styles.panel}>
            <SectionHeader
              eyebrow="06 / EXAMPLE: BASIC"
              title="Read-only value display"
              description="Pass just the value prop, with no demo-only UI, and JSON-shaped data renders as a tree."
            />
            {renderViewer(<Inspecta value={EXAMPLE_BASIC_VALUE} />)}
            <pre className={styles.code}>{`<Inspecta value={value} />`}</pre>
          </section>
        )}

        {active === "example-editing" && (
          <section className={styles.panel}>
            <SectionHeader
              eyebrow="07 / EXAMPLE: EDITING"
              title="Sync controlled onChange"
              description="Publish the nextRoot passed by onChange as the new controlled value, and the tree updates."
            />
            {renderViewer(
              <Inspecta
                value={exampleEditingValue}
                onChange={(event) => setExampleEditingValue(event.nextRoot)}
              />,
            )}
            <pre className={styles.code}>{`const [value, setValue] = useState(initialValue);

<Inspecta
  value={value}
  onChange={(event) => setValue(event.nextRoot)}
/>`}</pre>
          </section>
        )}

        {active === "example-adapters" && (
          <section className={styles.panel}>
            <SectionHeader
              eyebrow="08 / EXAMPLE: ADAPTERS"
              title="Custom type as a native value"
              description="Use valueAdapter to give a domain type display, edit, and redaction rules."
            />
            {renderViewer(
              <Inspecta value={exampleAdapterValue} adapters={demoAdapters} />,
            )}
            <pre className={styles.code}>{`<Inspecta value={value} adapters={demoAdapters} />`}</pre>
          </section>
        )}

        {active === "example-virtualization" && (
          <section className={styles.panel}>
            <SectionHeader
              eyebrow="09 / EXAMPLE: VIRTUALIZATION"
              title="100,000 rows, bounded DOM"
              description="The virtualization option renders only the visible area, keeping the DOM size constant."
            />
            {renderViewer(
              <Inspecta value={virtualValue} virtualization={{ height: 320 }} />,
            )}
            <pre className={styles.code}>{`<Inspecta value={value} virtualization={{ height: 320 }} />`}</pre>
          </section>
        )}

        {active === "advanced-ast" && (
          <section className={styles.panel}>
            <SectionHeader
              eyebrow="10 / ADVANCED: AST EXPLORER"
              title="Parse JS source, inspect the AST live."
              description="The Node instances acorn produces aren't plain objects, so valueAdapter's .collection() must be told to treat them as expandable."
            />
            <label className={styles.field}>
              JS source
              <textarea
                className={styles.astSourceInput}
                value={astSource}
                onChange={(event) => handleAstSourceChange(event.target.value)}
                rows={4}
                spellCheck={false}
              />
            </label>
            {astError && (
              <div className={`${styles.eventCard} ${styles.astError}`}>
                <span>Parse error: {astError}</span>
              </div>
            )}
            {renderViewer(<Inspecta value={astValue} adapters={astAdapters} />)}
            <pre className={styles.code}>{`valueAdapter("ast-node")
  .when((v): v is TypedNode => typeof v === "object" && v !== null && typeof (v as { type?: unknown }).type === "string")
  .collection(
    (value) => ({ kind: "ast-node", typeLabel: value.type, summary: value.type }),
    (value, child) =>
      Object.keys(value)
        .filter((k) => !["type", "start", "end", "loc"].includes(k))
        .map((k) => child.property(k, value[k])),
  )
  .build();`}</pre>
          </section>
        )}
      </div>
    </main>
  );
}
