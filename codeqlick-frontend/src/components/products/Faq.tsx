import styles from './Faq.module.css';

export type Question = { q: string; a: string };

/** Questions that open and close, in plain `<details>` (no script); the text is all in the page. */
export function Faq({ items }: { items: Question[] }) {
  return (
    <div className={styles.faq}>
      {items.map((item) => (
        <details key={item.q}>
          <summary>{item.q}</summary>
          <p>{item.a}</p>
        </details>
      ))}
    </div>
  );
}
