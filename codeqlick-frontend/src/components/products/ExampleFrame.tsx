import type { ReactNode } from 'react';
import styles from './pictures.module.css';

/**
 * The window every product picture draws in: a bar with the example project's name and a tag
 * saying the data is an example, then the console's tabs when the picture is not compact.
 * Hidden from assistive technology: the page's text says what the picture shows.
 */
export function ExampleFrame({
  crumb,
  scope = 'my-site',
  example,
  tabs,
  compact,
  tabsFromTablet,
  children,
}: {
  crumb: string;
  /** Where the page lives: a project (`my-site`) or, for the monitors, the team. */
  scope?: string;
  /** "Example data". */
  example: string;
  tabs?: { label: string; active?: boolean }[];
  compact?: boolean;
  /** Leaves the tabs out on phones, where the picture would be too tall. */
  tabsFromTablet?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`${styles.frame} ${compact ? styles.compact : ''}`} aria-hidden="true">
      <div className={styles.bar}>
        <span className={styles.dots}>
          <i />
          <i />
          <i />
        </span>
        <span className={styles.crumb}>
          <b className={styles.scope}>{scope}</b>
          {crumb ? (
            <>
              <span className={styles.sep}> / </span>
              {crumb}
            </>
          ) : null}
        </span>
        <span className={styles.example}>{example}</span>
      </div>
      {tabs && !compact ? (
        <div className={`${styles.tabs} ${tabsFromTablet ? styles.tabsWide : ''}`}>
          {tabs.map((tab) => (
            <span key={tab.label} className={`${styles.tab} ${tab.active ? styles.tabActive : ''}`}>
              {tab.label}
            </span>
          ))}
        </div>
      ) : null}
      <div className={styles.body}>{children}</div>
    </div>
  );
}
