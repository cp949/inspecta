import styles from "../page.module.css";
import { Icon, type IconName } from "./Icon";

export function NavButton<K extends string>({
  item,
  active,
  onSelect,
}: {
  item: { key: K; label: string; icon: IconName; ariaLabel?: string };
  active: K;
  onSelect: (key: K) => void;
}) {
  const accessibleLabel = item.ariaLabel ?? item.label;
  return (
    <button
      type="button"
      className={active === item.key ? styles.navItemActive : styles.navItem}
      onClick={() => onSelect(item.key)}
      title={accessibleLabel}
      aria-label={accessibleLabel}
      aria-current={active === item.key ? "page" : undefined}
    >
      <Icon name={item.icon} />
      <span className={styles.navItemLabel}>{item.label}</span>
      {active === item.key && <Icon name="chevron" size={15} />}
    </button>
  );
}

export function SectionHeader({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <div className={styles.sectionHeader}>
      <div>
        <p className={styles.kicker}>{eyebrow}</p>
        <h2>{title}</h2>
      </div>
      <p>{description}</p>
    </div>
  );
}
