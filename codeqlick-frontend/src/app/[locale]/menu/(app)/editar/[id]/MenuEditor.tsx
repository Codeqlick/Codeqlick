'use client';

import { unstable_rethrow } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { MenuView as MenuPage } from '@/components/menu/MenuView';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/Field';
import { TabList } from '@/components/ui/TabList';
import { WEEKDAYS, type Weekday } from '@/lib/booking';
import { compressLogo, compressPhoto } from '@/lib/compress-photo';
import {
  accentProblem,
  buildMenuLabels,
  canonicalHours,
  contentForApi,
  contentIssueCount,
  defaultTitle,
  hasEnglishTexts,
  hoursToText,
  isPauseOnly,
  isNumberPrice,
  languageOfLocale,
  MENU_ALLERGENS,
  MENU_CURRENCIES,
  menuAccent,
  menuPhotoPath,
  missingEnglishCount,
  modeOfErrors,
  moveItem,
  normalizeSlugInput,
  photoCount,
  readHours,
  resolveEnglish,
  suggestSlug,
  termsBlockEmptySave,
  withoutEnglish,
  type MenuAllergen,
  type MenuAppearance,
  type MenuCategory,
  type MenuContent,
  type MenuItem,
  type MenuLimits,
  type MenuSettings,
  type MenuTextsTwin,
  type MenuView,
} from '@/lib/menu';
import {
  checkSlugAction,
  saveMenuAction,
  uploadMenuLogoAction,
  uploadMenuPhotoAction,
  type SaveMenuResult,
  type UploadMenuLogoResult,
  type UploadMenuPhotoResult,
} from '../../../actions';
import { Appearance } from './Appearance';
import { ItemPhoto, type PhotoState } from './ItemPhoto';
import { OpeningHours } from './OpeningHours';
import styles from './editor.module.css';

/** A row the editor holds: the API's shape plus an id of its own for React (never sent). */
type EItem = MenuItem & { uid: string };
type ECategory = Omit<MenuCategory, 'items'> & { uid: string; items: EItem[] };

type EditorProps = {
  locale: string;
  /** The menu being edited, or null for a new one. */
  menu: MenuView | null;
  limits: MenuLimits;
  /** The menu host's origin, for the full link. */
  origin: string;
  /** Where "Made with Codeqlick" goes. */
  badgeHref: string;
  /** A website shows this menu: the site is in Spanish, so the menu cannot be in English. */
  linked?: boolean;
  /** The terms of Menu (decision 149). */
  terms: {
    /** The current version, which the checkbox accepts. */
    version: string;
    /** Show the checkbox: a new menu, or one whose owner has not accepted the current version. */
    ask: boolean;
    /** The website's section of the terms (absolute); none while the legal pages don't exist. */
    href: string | null;
    /** Arrived from the list's "resume" switch, which needs the terms first. */
    resume?: boolean;
  };
};

/**
 * Row ids of this page's own (never sent to the API; they name the fields). The rows loaded or
 * just saved get ids by position, the same on the server and in the browser; rows added by hand
 * get `n1`, `n2`... from a counter of the editor instance. No module-level counter: it grows
 * across requests on the server and restarts in the browser, so ids would repeat.
 */
function withUids(content: MenuContent): ECategory[] {
  return content.categories.map((category, c) => ({
    ...category,
    uid: `c${c}`,
    items: category.items.map((item, i) => ({ ...item, uid: `c${c}i${i}` })),
  }));
}

type Notice =
  | 'saved'
  | 'invalid'
  | 'stale'
  | 'limit'
  | 'slugLimit'
  | 'suspended'
  | 'notFound'
  | 'failed'
  | 'termsRequired'
  | 'termsChanged';

const NEW_SETTINGS = (language: MenuSettings['language']): MenuSettings => ({
  slug: '',
  kind: 'MENU',
  businessName: '',
  language,
  currency: 'EUR',
  title: defaultTitle('MENU', language),
  intro: '',
  address: '',
  openingNote: '',
  note: '',
  enabled: true,
  indexable: true,
});

function settingsOf(menu: MenuView): MenuSettings {
  const { slug, kind, businessName, language, currency, title } = menu;
  return {
    slug,
    kind,
    businessName,
    language,
    currency,
    title,
    intro: menu.intro,
    address: menu.address,
    openingNote: menu.openingNote,
    note: menu.note,
    enabled: menu.enabled,
    indexable: menu.indexable,
  };
}

/** The editor's content as the API takes it, for comparing with what was loaded. */
function plain(categories: ECategory[], twin: MenuTextsTwin = {}): MenuContent {
  return {
    en: twin,
    categories: categories.map(({ uid: _uid, items, ...category }) => ({
      ...category,
      items: items.map(({ uid: _itemUid, ...item }) => item),
    })),
  };
}

export function MenuEditor({
  locale,
  menu,
  limits,
  origin,
  badgeHref,
  linked = false,
  terms,
}: EditorProps) {
  const t = useTranslations('Menu.editor');
  const tm = useTranslations('Menu');
  const labels = useMemo(() => buildMenuLabels((key) => tm(key as never)), [tm]);
  const added = useRef(0);
  /** An id for a row added by hand: made in the event handler, never inside a state updater. */
  const newId = () => `n${++added.current}`;

  const [settings, setSettings] = useState<MenuSettings>(() =>
    menu ? settingsOf(menu) : NEW_SETTINGS(languageOfLocale(locale)),
  );
  const [categories, setCategories] = useState<ECategory[]>(() =>
    withUids(menu?.content ?? { categories: [{ name: '', items: [{ name: '' }] }] }),
  );
  const [revision, setRevision] = useState(menu?.revision ?? 0);
  // What was loaded or last saved: what "unsaved changes" compares with.
  const [saved, setSaved] = useState(() => ({
    settings: JSON.stringify(menu ? settingsOf(menu) : null),
    content: JSON.stringify(menu ? contentForApi(menu.content, menu.kind) : null),
    slug: menu?.slug ?? '',
    logo: menu?.logo ?? null,
    accentColor: menu?.accentColor ?? null,
    openingHours: JSON.stringify(canonicalHours(menu?.openingHours)),
  }));
  // The logo and the accent colour (architecture 4.20, 3b): the colour as typed, empty for the
  // default one.
  const [logo, setLogo] = useState<string | null>(menu?.logo ?? null);
  const [colour, setColour] = useState(menu?.accentColor ?? '');
  const [logoState, setLogoState] = useState<PhotoState>();
  // The weekly hours (3c) as typed, and the last ones that could all be read, for the preview.
  const [hoursText, setHoursText] = useState(() => hoursToText(menu?.openingHours));
  const [previewHours, setPreviewHours] = useState(() => canonicalHours(menu?.openingHours));
  const [errors, setErrors] = useState<Record<string, string>>(() =>
    terms.ask && terms.resume && menu
      ? { terms: t('terms.resume') }
      : ({} as Record<string, string>),
  );
  const [notice, setNotice] = useState<Notice | null>(null);
  const [view, setView] = useState<'edit' | 'preview'>('edit');
  // The English twins (architecture 4.20, 2a): the texts of the page itself, and which texts the
  // forms edit (the originals or their English twins).
  const [twin, setTwin] = useState<MenuTextsTwin>(() => menu?.content.en ?? {});
  const [mode, setMode] = useState<'original' | 'en'>('original');
  const [slugTouched, setSlugTouched] = useState(Boolean(menu));
  const [titleTouched, setTitleTouched] = useState(Boolean(menu));
  const [pending, startTransition] = useTransition();
  // The items' photos (architecture 4.20, 3a), by row: uploading, added, removed or refused.
  const [photoStates, setPhotoStates] = useState<Record<string, PhotoState>>({});
  // The terms of Menu: the box shows while the current version is not accepted. It is asked again
  // (unticked, with what was typed kept) when the API says so.
  const [askTerms, setAskTerms] = useState(terms.ask);
  const [termsVersion, setTermsVersion] = useState(terms.version);
  const [accepted, setAccepted] = useState(false);
  const [termsFocus, setTermsFocus] = useState(0);
  const [check, setCheck] = useState<{
    slug: string;
    result: { available: boolean; reason?: 'taken' | 'reserved' | 'invalid' } | null;
  } | null>(null);

  const isNew = !menu;
  const current = plain(categories, twin);
  const settingsDirty = isNew || JSON.stringify(settings) !== saved.settings;
  const contentDirty =
    isNew || JSON.stringify(contentForApi(current, settings.kind)) !== saved.content;
  const accentColor = colour.trim() ? colour.trim().toLowerCase() : null;
  // Only what changed is sent; null takes it off.
  const appearance: Partial<MenuAppearance> = {
    ...(logo !== saved.logo ? { logo } : {}),
    ...(accentColor !== saved.accentColor ? { accentColor } : {}),
  };
  const restyled = Object.keys(appearance).length > 0;
  const hours = readHours(hoursText);
  const hoursDirty =
    Object.keys(hours.problems).length > 0 || JSON.stringify(hours.hours) !== saved.openingHours;
  const dirty = settingsDirty || contentDirty || restyled || hoursDirty;
  // Only a menu in Spanish has English twins; the toggle is hidden on one in English.
  const hasTwinTexts = settings.language === 'ES';
  const en = hasTwinTexts && mode === 'en';
  const missing = missingEnglishCount(settings, current);
  const twinsBlockLanguage = settings.language === 'EN' && hasEnglishTexts(current);

  // The owner's limit, which counts hidden items too; uploads on their way count as well.
  const photoLimit = menu?.photoLimit ?? limits.photos;
  const photos = photoCount({ categories });
  const adding = categories.reduce(
    (total, category) =>
      total + category.items.filter((item) => !item.photo && photoStates[item.uid]?.busy).length,
    0,
  );
  const atPhotoLimit = photos + adding >= photoLimit;
  // Saving waits for them: a save made meanwhile would leave the new photo out.
  const uploading =
    Boolean(logoState?.busy) || Object.values(photoStates).some((state) => state.busy);

  // Unsaved changes warn before leaving.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // The link's live check, a moment after the person stops typing.
  const slug = settings.slug;
  const slugChanged = slug !== saved.slug;
  useEffect(() => {
    if (!slugChanged || slug.length < 3) return;
    const timer = window.setTimeout(() => {
      void checkSlugAction(slug, menu?.id ?? null).then((result) => setCheck({ slug, result }));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [slug, slugChanged, menu?.id]);
  const slugCheck = check?.slug === slug ? check.result : null;

  const change = (patch: Partial<MenuSettings>) => {
    setSettings((current) => ({ ...current, ...patch }));
    setNotice(null);
  };

  const setBusinessName = (name: string) => {
    change({ businessName: name, ...(slugTouched ? {} : { slug: suggestSlug(name) }) });
  };

  const setKindOrLanguage = (patch: Partial<Pick<MenuSettings, 'kind' | 'language'>>) => {
    const next = { ...settings, ...patch };
    change({
      ...patch,
      ...(titleTouched ? {} : { title: defaultTitle(next.kind, next.language) }),
    });
  };

  // Content edits. Moving, adding and removing shift the rows: errors by position no longer apply.
  const structure = (update: (list: ECategory[]) => ECategory[]) => {
    setCategories(update);
    setErrors({});
    setNotice(null);
  };
  const editCategory = (index: number, patch: Partial<ECategory>) => {
    setCategories((list) => list.map((c, i) => (i === index ? { ...c, ...patch } : c)));
    setNotice(null);
  };
  const editItem = (index: number, position: number, patch: Partial<EItem>) => {
    setCategories((list) =>
      list.map((category, i) =>
        i === index
          ? {
              ...category,
              items: category.items.map((item, p) =>
                p === position ? { ...item, ...patch } : item,
              ),
            }
          : category,
      ),
    );
    setNotice(null);
  };
  const toggleAllergen = (index: number, position: number, allergen: MenuAllergen, on: boolean) => {
    const current = categories[index]?.items[position]?.allergens ?? [];
    const next = MENU_ALLERGENS.filter((a) => (a === allergen ? on : current.includes(a)));
    editItem(index, position, { allergens: next.length > 0 ? next : undefined });
  };

  const setPhotoState = (uid: string, state: PhotoState) =>
    setPhotoStates((all) => ({ ...all, [uid]: state }));
  /** By row id, not by position: rows may move while a photo is on its way. */
  const setPhoto = (uid: string, photo: string | undefined) => {
    setCategories((list) =>
      list.map((category) => ({
        ...category,
        items: category.items.map((item) => (item.uid === uid ? { ...item, photo } : item)),
      })),
    );
    setNotice(null);
  };
  /** What the last save said about this photo no longer applies. */
  const clearPhotoErrors = (path: string) =>
    setErrors(({ [path]: _photo, content: _content, ...rest }) => rest);

  /** A picked photo is shrunk in the browser and sent at once; "Save" publishes it. */
  const pickPhoto = async (uid: string, path: string, file: File) => {
    if (!menu) return;
    setPhotoState(uid, { busy: true });
    setNotice(null);
    let small: File;
    try {
      small = await compressPhoto(file);
    } catch {
      setPhotoState(uid, { error: t('photo.notImage') });
      return;
    }
    let result: UploadMenuPhotoResult;
    try {
      const form = new FormData();
      form.set('file', small);
      result = await uploadMenuPhotoAction(locale, menu.id, form);
    } catch (error) {
      unstable_rethrow(error);
      setPhotoState(uid, { error: t('photo.failed') });
      return;
    }
    if (!result.ok) {
      setPhotoState(uid, { error: result.message });
      return;
    }
    setPhoto(uid, result.photo);
    clearPhotoErrors(path);
    setPhotoState(uid, { note: 'added' });
  };

  const removePhoto = (uid: string, path: string) => {
    setPhoto(uid, undefined);
    clearPhotoErrors(path);
    setPhotoState(uid, { note: 'removed' });
  };

  const clearError = (path: string) => {
    setErrors(({ [path]: _gone, ...rest }) => rest);
    setNotice(null);
  };

  /** A picked logo is shrunk in the browser (as a PNG) and sent at once; "Save" publishes it. */
  const pickLogo = async (file: File) => {
    if (!menu) return;
    setLogoState({ busy: true });
    setNotice(null);
    let small: File;
    try {
      small = await compressLogo(file);
    } catch {
      setLogoState({ error: t('logo.notImage') });
      return;
    }
    let result: UploadMenuLogoResult;
    try {
      const form = new FormData();
      form.set('file', small);
      result = await uploadMenuLogoAction(locale, menu.id, form);
    } catch (error) {
      unstable_rethrow(error);
      setLogoState({ error: t('logo.failed') });
      return;
    }
    if (!result.ok) {
      setLogoState({ error: result.message });
      return;
    }
    setLogo(result.logo);
    clearError('logo');
    setLogoState({ note: 'added' });
  };

  const removeLogo = () => {
    setLogo(null);
    clearError('logo');
    setLogoState({ note: 'removed' });
  };

  const changeColour = (value: string) => {
    setColour(value);
    clearError('accentColor');
  };

  const changeHours = (day: Weekday, value: string) => {
    const next = { ...hoursText, [day]: value };
    setHoursText(next);
    const read = readHours(next);
    if (Object.keys(read.problems).length === 0) setPreviewHours(read.hours);
    setErrors(({ [`openingHours.${day}`]: _day, openingHours: _all, ...rest }) => rest);
    setNotice(null);
  };

  const editTexts = (patch: Partial<MenuTextsTwin>) => {
    setTwin((value) => ({ ...value, ...patch }));
    setNotice(null);
  };
  /** The explicit way out when English is chosen for a menu that has English texts. */
  const removeTwins = () => {
    setTwin({});
    // The rows keep their ids (a photo may be on its way to one).
    setCategories((list) => withoutEnglish({ categories: list }).categories as ECategory[]);
    setMode('original');
    setErrors({});
    setNotice(null);
  };

  // The box takes the keyboard when something asks for it, once it is drawn.
  const focusTerms = () => setTermsFocus((n) => n + 1);
  useEffect(() => {
    if (termsFocus > 0 && askTerms) document.getElementById('menu-terms')?.focus();
  }, [termsFocus, askTerms]);

  const save = () => {
    if (uploading) return;
    const clientErrors: Record<string, string> = {};
    if (!settings.businessName.trim()) clientErrors.businessName = t('issues.required');
    if (slug.length < 3) clientErrors.slug = t('issues.invalid');
    const colourProblem = appearance.accentColor ? accentProblem(appearance.accentColor) : null;
    if (colourProblem) {
      clientErrors.accentColor = t(
        colourProblem.kind === 'contrast' ? 'issues.darkerColour' : 'appearance.colourFormat',
      );
    }
    for (const day of WEEKDAYS) {
      const problem = hours.problems[day];
      if (problem) clientErrors[`openingHours.${day}`] = t(`hours.${problem}`);
    }
    // A new menu needs the box ticked; an existing one lets the API say (pausing never asks).
    if (isNew && !accepted) clientErrors.terms = t('terms.required');
    if (Object.keys(clientErrors).length > 0) {
      setErrors(clientErrors);
      setNotice('invalid');
      setMode('original');
      if (Object.keys(clientErrors).join() === 'terms') focusTerms();
      return;
    }
    // Nothing to save and the box unticked: "Saved" would be a lie, the terms are what is missing.
    if (termsBlockEmptySave({ asking: askTerms, accepted, isNew, dirty })) {
      setErrors({ terms: t('terms.asked') });
      setNotice('termsRequired');
      focusTerms();
      return;
    }
    setErrors({});
    setNotice(null);
    startTransition(async () => {
      let result: SaveMenuResult;
      try {
        result = await saveMenuAction(locale, {
          id: menu?.id ?? null,
          revision,
          settings,
          content: contentForApi(current, settings.kind),
          appearance: restyled ? appearance : undefined,
          openingHours: hoursDirty ? hours.hours : undefined,
          changed: { settings: settingsDirty, content: contentDirty },
          terms: askTerms ? { accepted, version: termsVersion } : undefined,
          pauseOnly:
            !isNew &&
            !restyled &&
            !hoursDirty &&
            isPauseOnly(saved.settings, settings, contentDirty),
        });
      } catch (error) {
        // A redirect of the action (the account's session ended...) is Next's to follow.
        unstable_rethrow(error);
        // The request itself failed: what was typed stays, and the person is told.
        setNotice('failed');
        return;
      }
      if (result.ok) {
        const next = result.menu;
        setSettings(settingsOf(next));
        setCategories(withUids(next.content));
        // The saved rows have new ids.
        setPhotoStates({});
        setLogoState(undefined);
        setLogo(next.logo ?? null);
        setColour(next.accentColor ?? '');
        setHoursText(hoursToText(next.openingHours));
        setPreviewHours(canonicalHours(next.openingHours));
        setTwin(next.content.en ?? {});
        setRevision(next.revision);
        setSaved({
          settings: JSON.stringify(settingsOf(next)),
          content: JSON.stringify(contentForApi(next.content, next.kind)),
          slug: next.slug,
          logo: next.logo ?? null,
          accentColor: next.accentColor ?? null,
          openingHours: JSON.stringify(canonicalHours(next.openingHours)),
        });
        setNotice('saved');
        setAccepted(false);
        if (next.termsAccepted) setAskTerms(false);
        return;
      }
      if (result.reason === 'termsRequired' || result.reason === 'termsChanged') {
        // Nothing was lost: show the box (unticked) with the reason and take the keyboard to it.
        setAskTerms(true);
        setAccepted(false);
        if (result.termsVersion) setTermsVersion(result.termsVersion);
        setErrors({ terms: t(result.reason === 'termsChanged' ? 'terms.changed' : 'terms.asked') });
        setNotice(result.reason);
        focusTerms();
        return;
      }
      setErrors(result.errors);
      setNotice(result.reason);
      // Open where the first fault is: the English twins or the originals.
      const faultMode = modeOfErrors(result.errors);
      if (faultMode && settings.language === 'ES') setMode(faultMode);
    });
  };

  const contentErrors = contentIssueCount(errors);
  const atCategoryLimit = categories.length >= limits.categories;
  const name = (value: string, n: number, key: 'categoryN' | 'itemN') =>
    value.trim() || t(key, { n });

  // The preview follows the toggle: in English it is the page as /en/<link> shows it.
  const resolved = en ? resolveEnglish(settings, current) : null;
  const previewMenu = {
    ...(resolved?.texts ?? settings),
    id: menu?.id,
    textsLanguage: en ? ('EN' as const) : settings.language,
    showBadge: limits.showBadge,
    logo,
    // The preview keeps the default colour until the typed one can be read on white.
    accentColor: accentColor && !accentProblem(accentColor) ? menuAccent(accentColor) : null,
    openingHours: previewHours,
    content: resolved?.content ?? plain(categories),
  };
  const fullLink = `${origin.replace(/\/$/, '')}/${slug || '…'}`;

  const slugStatus = slugChanged
    ? slugCheck
      ? slugCheck.available
        ? t('slugAvailable')
        : t(`issues.${slugCheck.reason === 'invalid' ? 'invalid' : (slugCheck.reason ?? 'taken')}`)
      : slug.length >= 3
        ? t('slugChecking')
        : null
    : null;
  const slugUnavailable = slugCheck?.available === false;

  const notices: Record<Notice, { tone: 'success' | 'error'; text: string }> = {
    saved: { tone: 'success', text: t('saved') },
    invalid: { tone: 'error', text: t('invalid') },
    stale: { tone: 'error', text: t('stale') },
    limit: { tone: 'error', text: t('limit') },
    slugLimit: { tone: 'error', text: t('slugLimit') },
    suspended: { tone: 'error', text: t('suspended') },
    notFound: { tone: 'error', text: t('notFound') },
    failed: { tone: 'error', text: t('failed') },
    termsRequired: { tone: 'error', text: t('terms.askedNotice') },
    termsChanged: { tone: 'error', text: t('terms.changedNotice') },
  };
  const shown = notice ? notices[notice] : null;

  return (
    <form
      className={styles.editor}
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      noValidate
    >
      <fieldset className={styles.viewSwitch}>
        <legend className="visually-hidden">{t('viewLabel')}</legend>
        <button
          type="button"
          aria-pressed={view === 'edit'}
          className={styles.viewButton}
          onClick={() => setView('edit')}
        >
          {t('tabEdit')}
        </button>
        <button
          type="button"
          aria-pressed={view === 'preview'}
          className={styles.viewButton}
          onClick={() => setView('preview')}
        >
          {t('tabPreview')}
        </button>
      </fieldset>

      <div className={styles.layout} data-view={view}>
        <div className={styles.fields} data-panel="edit">
          {hasTwinTexts ? (
            <div className={styles.langBar}>
              <TabList
                label={t('english.editing')}
                value={mode}
                onChange={setMode}
                items={[
                  {
                    value: 'original',
                    label: 'Español',
                    lang: 'es',
                    controls: 'menu-editor-fields',
                  },
                  { value: 'en', label: 'English', lang: 'en', controls: 'menu-editor-fields' },
                ]}
              />
              <span className={styles.langHint}>
                {mode === 'en'
                  ? t('english.editingEnglish')
                  : missing > 0
                    ? t('english.missing', { count: missing })
                    : null}
              </span>
            </div>
          ) : null}

          <div
            id="menu-editor-fields"
            className={styles.panel}
            role={hasTwinTexts ? 'tabpanel' : undefined}
            aria-label={hasTwinTexts ? t('english.editing') : undefined}
          >
            {en ? (
              <section className={styles.card} aria-labelledby="menu-business">
                <h2 id="menu-business" className={styles.cardTitle}>
                  {t('businessTitle')}
                </h2>
                <Input
                  id="menu-title-en"
                  lang="en"
                  label={t('english.fieldLabel', { label: t('title') })}
                  value={twin.title ?? ''}
                  placeholder={settings.title}
                  hint={
                    settings.title ? t('english.originalHint', { text: settings.title }) : undefined
                  }
                  maxLength={80}
                  error={errors['en.title']}
                  onChange={(event) => editTexts({ title: event.target.value })}
                />
                <Textarea
                  id="menu-intro-en"
                  lang="en"
                  label={t('english.fieldLabel', { label: t('intro') })}
                  optionalLabel={t('optional')}
                  value={twin.intro ?? ''}
                  placeholder={settings.intro}
                  hint={
                    settings.intro ? t('english.originalHint', { text: settings.intro }) : undefined
                  }
                  rows={2}
                  maxLength={300}
                  error={errors['en.intro']}
                  onChange={(event) => editTexts({ intro: event.target.value })}
                />
                <Textarea
                  id="menu-opening-en"
                  lang="en"
                  label={t('english.fieldLabel', { label: t('openingNote') })}
                  optionalLabel={t('optional')}
                  value={twin.openingNote ?? ''}
                  placeholder={settings.openingNote}
                  hint={
                    settings.openingNote
                      ? t('english.originalHint', { text: settings.openingNote })
                      : undefined
                  }
                  rows={2}
                  maxLength={300}
                  error={errors['en.openingNote']}
                  onChange={(event) => editTexts({ openingNote: event.target.value })}
                />
                <Textarea
                  id="menu-note-en"
                  lang="en"
                  label={t('english.fieldLabel', { label: t('note') })}
                  optionalLabel={t('optional')}
                  value={twin.note ?? ''}
                  placeholder={settings.note}
                  hint={
                    settings.note ? t('english.originalHint', { text: settings.note }) : undefined
                  }
                  rows={2}
                  maxLength={300}
                  error={errors['en.note']}
                  onChange={(event) => editTexts({ note: event.target.value })}
                />
                {errors.en ? <p className={styles.fieldError}>{errors.en}</p> : null}
              </section>
            ) : null}

            {en ? null : (
              <section className={styles.card} aria-labelledby="menu-business">
                <h2 id="menu-business" className={styles.cardTitle}>
                  {t('businessTitle')}
                </h2>
                <Input
                  id="menu-name"
                  label={t('businessName')}
                  value={settings.businessName}
                  maxLength={80}
                  required
                  autoComplete="organization"
                  error={errors.businessName}
                  onChange={(event) => setBusinessName(event.target.value)}
                />
                <div className={styles.row}>
                  <Select
                    id="menu-kind"
                    label={t('kind')}
                    value={settings.kind}
                    options={[
                      { value: 'MENU', label: t('kindMenu') },
                      { value: 'CATALOGUE', label: t('kindCatalogue') },
                    ]}
                    onChange={(event) =>
                      setKindOrLanguage({ kind: event.target.value as MenuSettings['kind'] })
                    }
                  />
                  <Select
                    id="menu-language"
                    label={t('language')}
                    value={settings.language}
                    hint={linked ? t('languageLinked') : t('languageHint')}
                    options={[
                      { value: 'EN', label: 'English', disabled: linked },
                      { value: 'ES', label: 'Español' },
                    ]}
                    error={errors.language}
                    onChange={(event) =>
                      setKindOrLanguage({
                        language: event.target.value as MenuSettings['language'],
                      })
                    }
                  />
                </div>
                {twinsBlockLanguage ? (
                  <Alert tone="warning">
                    {t('issues.englishTexts')}{' '}
                    <button type="button" className={styles.linkButton} onClick={removeTwins}>
                      {t('english.remove')}
                    </button>
                  </Alert>
                ) : null}
                <Input
                  id="menu-slug"
                  label={t('slug')}
                  value={slug}
                  maxLength={40}
                  required
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  mono
                  hint={
                    <>
                      {t('slugHint')} <strong>{fullLink}</strong>
                      {slugStatus ? (
                        <output className={slugUnavailable ? styles.bad : styles.ok}>
                          {' · '}
                          {slugStatus}
                        </output>
                      ) : null}
                    </>
                  }
                  error={errors.slug}
                  onChange={(event) => {
                    setSlugTouched(true);
                    change({ slug: normalizeSlugInput(event.target.value) });
                  }}
                />
                {!isNew && slugChanged ? <Alert tone="warning">{t('slugChange')}</Alert> : null}
                <div className={styles.row}>
                  <Select
                    id="menu-currency"
                    label={t('currency')}
                    value={settings.currency}
                    options={MENU_CURRENCIES.map((code) => ({ value: code, label: code }))}
                    error={errors.currency}
                    onChange={(event) =>
                      change({ currency: event.target.value as MenuSettings['currency'] })
                    }
                  />
                  <Input
                    id="menu-title"
                    label={t('title')}
                    value={settings.title}
                    maxLength={80}
                    error={errors.title}
                    onChange={(event) => {
                      setTitleTouched(true);
                      change({ title: event.target.value });
                    }}
                  />
                </div>
                <Textarea
                  id="menu-intro"
                  label={t('intro')}
                  optionalLabel={t('optional')}
                  value={settings.intro}
                  rows={2}
                  maxLength={300}
                  error={errors.intro}
                  onChange={(event) => change({ intro: event.target.value })}
                />
                <Input
                  id="menu-address"
                  label={t('address')}
                  optionalLabel={t('optional')}
                  hint={t('addressHint')}
                  value={settings.address}
                  maxLength={160}
                  autoComplete="street-address"
                  error={errors.address}
                  onChange={(event) => change({ address: event.target.value })}
                />
                <Textarea
                  id="menu-opening"
                  label={t('openingNote')}
                  optionalLabel={t('optional')}
                  hint={t('openingNoteHint')}
                  value={settings.openingNote}
                  rows={2}
                  maxLength={300}
                  error={errors.openingNote}
                  onChange={(event) => change({ openingNote: event.target.value })}
                />
                <Textarea
                  id="menu-note"
                  label={t('note')}
                  optionalLabel={t('optional')}
                  hint={t('noteHint')}
                  value={settings.note}
                  rows={2}
                  maxLength={300}
                  error={errors.note}
                  onChange={(event) => change({ note: event.target.value })}
                />
              </section>
            )}

            {/* Only `PATCH` takes the hours: a menu that isn't created yet has none. */}
            {!en && menu ? (
              <OpeningHours
                text={hoursText}
                problems={hours.problems}
                errors={errors}
                linked={linked}
                onChange={changeHours}
              />
            ) : null}

            {/* A menu that isn't created yet has nowhere to keep a logo. */}
            {!en && menu ? (
              <Appearance
                logoSrc={menuPhotoPath(menu.id, logo)}
                logoState={logoState}
                colour={colour}
                saving={pending}
                logoError={errors.logo}
                colourError={errors.accentColor}
                onPickLogo={(file) => void pickLogo(file)}
                onRemoveLogo={removeLogo}
                onColour={changeColour}
              />
            ) : null}

            {en ? null : (
              <section className={styles.card} aria-labelledby="menu-visibility">
                <h2 id="menu-visibility" className={styles.cardTitle}>
                  {t('visibilityTitle')}
                </h2>
                <Checkbox
                  id="menu-enabled"
                  label={t('enabled')}
                  hint={t('enabledHint')}
                  checked={settings.enabled}
                  onChange={(event) => change({ enabled: event.target.checked })}
                />
                <Checkbox
                  id="menu-noindex"
                  label={t('noindex')}
                  hint={t('noindexHint')}
                  checked={!settings.indexable}
                  onChange={(event) => change({ indexable: !event.target.checked })}
                />
              </section>
            )}

            <section className={styles.content} aria-labelledby="menu-content">
              <h2 id="menu-content" className={styles.cardTitle}>
                {t('contentTitle')}
              </h2>
              <p className={styles.muted}>{en ? t('english.contentLead') : t('contentLead')}</p>
              {settings.kind === 'MENU' && !en ? (
                <Alert tone="warning">{t('allergenWarning')}</Alert>
              ) : null}
              {en ? null : menu ? (
                <p id="menu-photo-count" className={styles.muted}>
                  {t('photo.count', { count: photos, limit: photoLimit })}
                  {atPhotoLimit ? ` · ${t('photo.limitReached')}` : null}
                </p>
              ) : (
                // A menu that isn't created yet has nowhere to keep them.
                <p className={styles.muted}>{t('photo.afterCreate')}</p>
              )}
              {errors.content ? <Alert tone="error">{errors.content}</Alert> : null}
              {contentErrors > 0 ? (
                <Alert tone="error">{t('contentErrors', { count: contentErrors })}</Alert>
              ) : null}
              <ol className={styles.categories}>
                {categories.map((category, index) => {
                  const label = name(category.name, index + 1, 'categoryN');
                  const atItemLimit = category.items.length >= limits.itemsPerCategory;
                  return (
                    <li key={category.uid} className={styles.category}>
                      {en ? (
                        <div className={styles.categoryHead}>
                          <Input
                            id={`cat-${category.uid}-en`}
                            lang="en"
                            className={styles.grow}
                            label={t('english.fieldLabel', { label: t('categoryName') })}
                            placeholder={category.name}
                            hint={
                              category.name
                                ? t('english.originalHint', { text: category.name })
                                : undefined
                            }
                            value={category.en?.name ?? ''}
                            maxLength={60}
                            error={
                              errors[`categories.${index}.en.name`] ??
                              errors[`categories.${index}.en`]
                            }
                            onChange={(event) =>
                              editCategory(index, { en: { name: event.target.value } })
                            }
                          />
                        </div>
                      ) : (
                        <div className={styles.categoryHead}>
                          <Input
                            id={`cat-${category.uid}`}
                            className={styles.grow}
                            label={t('categoryName')}
                            placeholder={t('categoryPlaceholder')}
                            value={category.name}
                            maxLength={60}
                            error={errors[`categories.${index}.name`]}
                            onChange={(event) => editCategory(index, { name: event.target.value })}
                          />
                          <div className={styles.rowActions}>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={index === 0}
                              aria-label={t('moveUp', { name: label })}
                              onClick={() => structure((list) => moveItem(list, index, index - 1))}
                            >
                              ↑
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={index === categories.length - 1}
                              aria-label={t('moveDown', { name: label })}
                              onClick={() => structure((list) => moveItem(list, index, index + 1))}
                            >
                              ↓
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={categories.length <= 1}
                              aria-label={t('removeCategory', { name: label })}
                              onClick={() =>
                                structure((list) => list.filter((_, i) => i !== index))
                              }
                            >
                              {t('remove')}
                            </Button>
                          </div>
                        </div>
                      )}

                      <ol className={styles.items}>
                        {category.items.map((item, position) => {
                          const itemLabel = name(item.name, position + 1, 'itemN');
                          const base = `categories.${index}.items.${position}`;
                          return (
                            <li
                              key={item.uid}
                              className={styles.item}
                              data-hidden={item.hidden ? '' : undefined}
                            >
                              {en ? (
                                <>
                                  <div className={styles.itemFields}>
                                    <Input
                                      id={`item-${item.uid}-name-en`}
                                      lang="en"
                                      className={styles.grow}
                                      label={t('english.fieldLabel', { label: t('itemName') })}
                                      placeholder={item.name}
                                      hint={
                                        item.name
                                          ? t('english.originalHint', { text: item.name })
                                          : undefined
                                      }
                                      value={item.en?.name ?? ''}
                                      maxLength={80}
                                      error={errors[`${base}.en.name`] ?? errors[`${base}.en`]}
                                      onChange={(event) =>
                                        editItem(index, position, {
                                          en: { ...item.en, name: event.target.value },
                                        })
                                      }
                                    />
                                    {!isNumberPrice(item.price) &&
                                    (item.price?.trim() || item.en?.price?.trim()) ? (
                                      <Input
                                        id={`item-${item.uid}-price-en`}
                                        lang="en"
                                        className={styles.price}
                                        label={t('english.fieldLabel', { label: t('itemPrice') })}
                                        placeholder={item.price}
                                        hint={
                                          item.price?.trim()
                                            ? t('english.priceHint', { text: item.price })
                                            : t('english.originalEmpty')
                                        }
                                        value={item.en?.price ?? ''}
                                        maxLength={20}
                                        error={errors[`${base}.en.price`]}
                                        onChange={(event) =>
                                          editItem(index, position, {
                                            en: { ...item.en, price: event.target.value },
                                          })
                                        }
                                      />
                                    ) : null}
                                  </div>
                                  {item.description?.trim() || item.en?.description?.trim() ? (
                                    <Textarea
                                      id={`item-${item.uid}-description-en`}
                                      lang="en"
                                      label={t('english.fieldLabel', {
                                        label: t('itemDescription'),
                                      })}
                                      optionalLabel={t('optional')}
                                      placeholder={item.description}
                                      hint={
                                        item.description?.trim()
                                          ? t('english.originalHint', { text: item.description })
                                          : t('english.originalEmpty')
                                      }
                                      value={item.en?.description ?? ''}
                                      rows={2}
                                      maxLength={200}
                                      error={errors[`${base}.en.description`]}
                                      onChange={(event) =>
                                        editItem(index, position, {
                                          en: { ...item.en, description: event.target.value },
                                        })
                                      }
                                    />
                                  ) : null}
                                </>
                              ) : (
                                <>
                                  <div className={styles.itemFields}>
                                    <Input
                                      id={`item-${item.uid}-name`}
                                      className={styles.grow}
                                      label={t('itemName')}
                                      value={item.name}
                                      maxLength={80}
                                      error={errors[`${base}.name`]}
                                      onChange={(event) =>
                                        editItem(index, position, { name: event.target.value })
                                      }
                                    />
                                    <Input
                                      id={`item-${item.uid}-price`}
                                      className={styles.price}
                                      label={t('itemPrice')}
                                      value={item.price ?? ''}
                                      maxLength={20}
                                      inputMode="decimal"
                                      error={errors[`${base}.price`]}
                                      onChange={(event) =>
                                        editItem(index, position, { price: event.target.value })
                                      }
                                    />
                                  </div>
                                  <Textarea
                                    id={`item-${item.uid}-description`}
                                    label={t('itemDescription')}
                                    optionalLabel={t('optional')}
                                    value={item.description ?? ''}
                                    rows={2}
                                    maxLength={200}
                                    error={errors[`${base}.description`]}
                                    onChange={(event) =>
                                      editItem(index, position, { description: event.target.value })
                                    }
                                  />
                                  {menu ? (
                                    <ItemPhoto
                                      id={`item-${item.uid}-photo`}
                                      name={itemLabel}
                                      src={menuPhotoPath(menu.id, item.photo)}
                                      state={photoStates[item.uid]}
                                      saving={pending}
                                      atLimit={atPhotoLimit}
                                      limitId="menu-photo-count"
                                      error={errors[`${base}.photo`]}
                                      onPick={(file) =>
                                        void pickPhoto(item.uid, `${base}.photo`, file)
                                      }
                                      onRemove={() => removePhoto(item.uid, `${base}.photo`)}
                                    />
                                  ) : null}
                                  {settings.kind === 'MENU' ? (
                                    <details className={styles.allergens}>
                                      <summary>
                                        {t('allergens', { count: item.allergens?.length ?? 0 })}
                                      </summary>
                                      <div className={styles.allergenList}>
                                        {MENU_ALLERGENS.map((allergen) => (
                                          <Checkbox
                                            key={allergen}
                                            id={`item-${item.uid}-${allergen}`}
                                            label={tm(`allergens.${allergen}`)}
                                            checked={item.allergens?.includes(allergen) ?? false}
                                            onChange={(event) =>
                                              toggleAllergen(
                                                index,
                                                position,
                                                allergen,
                                                event.target.checked,
                                              )
                                            }
                                          />
                                        ))}
                                      </div>
                                      {errors[`${base}.allergens`] ? (
                                        <p className={styles.fieldError}>
                                          {errors[`${base}.allergens`]}
                                        </p>
                                      ) : null}
                                    </details>
                                  ) : null}
                                  <div className={styles.itemFoot}>
                                    <Checkbox
                                      id={`item-${item.uid}-sold`}
                                      label={t('itemSoldOut')}
                                      checked={item.soldOut ?? false}
                                      onChange={(event) =>
                                        editItem(index, position, { soldOut: event.target.checked })
                                      }
                                    />
                                    <Checkbox
                                      id={`item-${item.uid}-hidden`}
                                      label={t('itemHidden')}
                                      checked={item.hidden ?? false}
                                      onChange={(event) =>
                                        editItem(index, position, { hidden: event.target.checked })
                                      }
                                    />
                                    <div className={styles.rowActions}>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={position === 0}
                                        aria-label={t('moveUp', { name: itemLabel })}
                                        onClick={() =>
                                          structure((list) =>
                                            list.map((c, i) =>
                                              i === index
                                                ? {
                                                    ...c,
                                                    items: moveItem(
                                                      c.items,
                                                      position,
                                                      position - 1,
                                                    ),
                                                  }
                                                : c,
                                            ),
                                          )
                                        }
                                      >
                                        ↑
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={position === category.items.length - 1}
                                        aria-label={t('moveDown', { name: itemLabel })}
                                        onClick={() =>
                                          structure((list) =>
                                            list.map((c, i) =>
                                              i === index
                                                ? {
                                                    ...c,
                                                    items: moveItem(
                                                      c.items,
                                                      position,
                                                      position + 1,
                                                    ),
                                                  }
                                                : c,
                                            ),
                                          )
                                        }
                                      >
                                        ↓
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label={t('removeItem', { name: itemLabel })}
                                        onClick={() =>
                                          structure((list) =>
                                            list.map((c, i) =>
                                              i === index
                                                ? {
                                                    ...c,
                                                    items: c.items.filter((_, p) => p !== position),
                                                  }
                                                : c,
                                            ),
                                          )
                                        }
                                      >
                                        {t('remove')}
                                      </Button>
                                    </div>
                                  </div>
                                </>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                      {en ? null : (
                        <div>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={atItemLimit}
                            onClick={() => {
                              const row = { uid: newId(), name: '' };
                              structure((list) =>
                                list.map((c, i) =>
                                  i === index ? { ...c, items: [...c.items, row] } : c,
                                ),
                              );
                            }}
                          >
                            {t('addItem')}
                            <span className="visually-hidden"> — {label}</span>
                          </Button>
                          {atItemLimit ? (
                            <p className={styles.muted}>
                              {t('limitItems', { count: limits.itemsPerCategory })}
                            </p>
                          ) : null}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
              {en ? null : (
                <div>
                  <Button
                    variant="outline"
                    disabled={atCategoryLimit}
                    onClick={() => {
                      const row = { uid: newId(), name: '', items: [{ uid: newId(), name: '' }] };
                      structure((list) => [...list, row]);
                    }}
                  >
                    {t('addCategory')}
                  </Button>
                  {atCategoryLimit ? (
                    <p className={styles.muted}>
                      {t('limitCategories', { count: limits.categories })}
                    </p>
                  ) : null}
                </div>
              )}
            </section>
          </div>
        </div>

        <aside className={styles.preview} data-panel="preview" aria-labelledby="menu-preview">
          <h2 id="menu-preview" className={styles.cardTitle}>
            {t('previewTitle')}
          </h2>
          <p className={styles.muted}>{t('previewNote')}</p>
          <div className={styles.previewFrame}>
            <MenuPage
              menu={previewMenu}
              labels={labels}
              uiLocale={locale}
              badgeHref={badgeHref}
              preview
            />
          </div>
        </aside>
      </div>

      {askTerms ? (
        <section className={styles.terms} aria-labelledby="menu-terms-title">
          <h2 id="menu-terms-title" className={styles.cardTitle}>
            {t('terms.title')}
          </h2>
          <Checkbox
            id="menu-terms"
            label={t.rich('terms.label', {
              link: (chunks) =>
                terms.href ? (
                  <a href={terms.href} target="_blank" rel="noopener">
                    {chunks}
                    <span className="visually-hidden"> {t('terms.newTab')}</span>
                  </a>
                ) : (
                  chunks
                ),
            })}
            hint={isNew ? undefined : t('terms.why')}
            checked={accepted}
            error={errors.terms}
            required
            onChange={(event) => {
              setAccepted(event.target.checked);
              setNotice(null);
              setErrors((all) => ({ ...all, terms: '' }));
            }}
          />
        </section>
      ) : null}

      <div className={styles.saveBar}>
        <div className={styles.saveText} aria-live="polite">
          {shown ? (
            <Alert tone={shown.tone}>
              {shown.text}
              {notice === 'stale' ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className={styles.linkButton}
                    onClick={() => window.location.reload()}
                  >
                    {t('reload')}
                  </button>
                </>
              ) : null}
            </Alert>
          ) : dirty && !isNew ? (
            <p className={styles.muted}>{t('unsaved')}</p>
          ) : null}
        </div>
        <Button type="submit" disabled={pending || uploading || slugUnavailable}>
          {pending ? t('saving') : isNew ? t('create') : t('save')}
        </Button>
      </div>
    </form>
  );
}
