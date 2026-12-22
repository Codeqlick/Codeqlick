'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Input } from '@/components/ui/Field';
import { WEEKDAYS, type Weekday } from '@/lib/booking';
import type { HoursProblem, MenuHoursText } from '@/lib/menu';
import styles from './editor.module.css';

type OpeningHoursProps = {
  /** What each day's field holds. */
  text: MenuHoursText;
  problems: Partial<Record<Weekday, HoursProblem>>;
  /** The editor's field errors: `openingHours` and `openingHours.<day>` are this card's. */
  errors: Record<string, string>;
  /** A website shows this menu, with hours of its own. */
  linked: boolean;
  onChange: (day: Weekday, value: string) => void;
};

/**
 * The editor's "Opening hours" card (architecture 4.20, 3c): one text field per weekday, written
 * as in the Citas editor, empty meaning closed. What is wrong with a day is said on leaving it.
 */
export function OpeningHours({ text, problems, errors, linked, onChange }: OpeningHoursProps) {
  const t = useTranslations('Menu.editor.hours');
  const td = useTranslations('Menu.days');
  const [left, setLeft] = useState<Partial<Record<Weekday, boolean>>>({});

  return (
    <section className={styles.card} aria-labelledby="menu-hours">
      <h2 id="menu-hours" className={styles.cardTitle}>
        {t('title')}
      </h2>
      <p className={styles.muted}>{t('lead')}</p>
      {linked ? <p className={styles.muted}>{t('linked')}</p> : null}
      {errors.openingHours ? <p className={styles.fieldError}>{errors.openingHours}</p> : null}
      <div className={styles.row}>
        {WEEKDAYS.map((day) => {
          const problem = left[day] ? problems[day] : undefined;
          return (
            <Input
              key={day}
              id={`menu-hours-${day}`}
              label={td(day)}
              placeholder={t('closed')}
              value={text[day]}
              maxLength={40}
              mono
              autoComplete="off"
              spellCheck={false}
              error={problem ? t(problem) : errors[`openingHours.${day}`]}
              onBlur={() => setLeft((all) => ({ ...all, [day]: true }))}
              onChange={(event) => {
                setLeft((all) => ({ ...all, [day]: false }));
                onChange(day, event.target.value);
              }}
            />
          );
        })}
      </div>
    </section>
  );
}
