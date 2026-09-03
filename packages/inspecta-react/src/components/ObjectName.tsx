import Theme from '../themes/getStyle.js';
import type { TreeNodeProps } from '../internalTypes.js';

export type ObjectNameProps = Pick<
  TreeNodeProps,
  'parent_type' | 'namespace' | 'quotesOnKeys' | 'theme' | 'jsvRoot' | 'name' | 'displayArrayKey'
>;

export default function ObjectName(props: ObjectNameProps) {
  const { parent_type, quotesOnKeys, theme, jsvRoot, name, displayArrayKey } = props;
  const display_name = name ? String(name) : '';

  if (jsvRoot && (name === false || name === null)) {
    return <span />;
  }

  if (parent_type === 'array') {
    if (!displayArrayKey) {
      return <span />;
    }
    return (
      <span {...Theme(theme, 'array-key')}>
        <span className="array-key">{display_name}</span>
        <span {...Theme(theme, 'colon')}>:</span>
      </span>
    );
  }

  return (
    <span {...Theme(theme, 'object-name')}>
      <span className="object-key">
        {quotesOnKeys && <span style={{ verticalAlign: 'top' }}>&quot;</span>}
        <span>{display_name}</span>
        {quotesOnKeys && <span style={{ verticalAlign: 'top' }}>&quot;</span>}
      </span>
      <span {...Theme(theme, 'colon')}>:</span>
    </span>
  );
}
