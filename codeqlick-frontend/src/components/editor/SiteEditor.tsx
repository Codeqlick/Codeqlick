'use client';

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslations } from 'next-intl';
import {
  applyStyleAction,
  discardDraftAction,
  publishDraftAction,
  saveDraftAction,
  uploadEditorPhotoAction,
  type EditorResult,
} from '@/app/[locale]/portal/projects/[id]/site/editor/actions';
import { TabList } from '@/components/ui/TabList';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import type { SiteEditorView, SiteMenu } from '@/lib/api/types';
import {
  dayOf,
  liveTexts,
  menuCountsInEnglish,
  missingEnglish,
  noticeState,
  setAt,
  structureOf,
  themeVars,
  getAt,
  type Content,
  type Json,
} from './content';
import {
  AllergensField,
  ColorField,
  DateField,
  EditorContext,
  ImageField,
  LinkField,
  ListField,
  SelectField,
  TextField,
  Toggle,
} from './fields';
import { needsRebuild, viewAfter, withMenu } from './editor-state';
import { MenuLinkBlock } from './MenuLink';
import styles from './SiteEditor.module.css';

const SAVE_AFTER_MS = 900;
/** The preview's "desktop" width, scaled down to fit. */
const DESKTOP_WIDTH = 1280;
const SECTION_KEYS = ['services', 'about', 'gallery', 'testimonials'] as const;
/** Where each part of the form is in the preview (the template's ids). */
const ANCHORS: Record<string, string> = {
  services: 'servicios',
  about: 'nosotros',
  gallery: 'galeria',
  testimonials: 'opiniones',
  banner: 'banner-title',
  notices: 'avisos',
  contact: 'contacto',
};
const SCHEMA_TYPES = [
  'LocalBusiness',
  'HairSalon',
  'BeautySalon',
  'Restaurant',
  'CafeOrCoffeeShop',
  'Bakery',
  'Store',
  'Florist',
  'Physiotherapy',
  'MedicalClinic',
  'Dentist',
  'Attorney',
  'AccountingService',
  'ProfessionalService',
  'HomeAndConstructionBusiness',
  'Plumber',
  'Electrician',
  'AutoRepair',
  'SportsActivityLocation',
  'EducationalOrganization',
] as const;

type Status = 'saved' | 'pending' | 'saving' | 'building' | 'invalid' | 'failed';

/**
 * The website editor (architecture 8.2, decision 18): forms on one side, the draft's preview on
 * the other. Changes are saved as the draft shortly after typing; texts and the theme reach the
 * preview at once, anything else rebuilds it.
 */
export function SiteEditor({
  locale,
  projectId,
  initial,
  presetNames,
  liveUrl,
  newBookingPageUrl,
  menuAppUrl,
}: {
  locale: AppLocale;
  projectId: string;
  initial: SiteEditorView;
  /** Each style's name and kind ("Alba Estudio — Peluquería"). */
  presetNames: Record<string, string>;
  liveUrl: string;
  /** Citas's page editor for a new page, for clients without a booking page. */
  newBookingPageUrl: string;
  /** The Menu app's editor address, without a menu id (`…/editar`), for the linked menu. */
  menuAppUrl: string;
}) {
  const t = useTranslations('SiteEditor');
  const [view, setView] = useState(initial);
  const [content, setContent] = useState(initial.content as Content);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Status>('saved');
  const [frame, setFrame] = useState(0);
  const [tab, setTab] = useState<'edit' | 'preview'>('edit');
  const [width, setWidth] = useState<'desktop' | 'phone'>('desktop');
  const [published, setPublished] = useState(false);
  /** The page the preview shows: the home page, or the menu's own page while editing it. */
  const [page, setPage] = useState<'' | 'carta'>('');
  /** The language the forms edit and the preview shows (decision 106). */
  const [chosenLang, setLang] = useState<'es' | 'en'>('es');
  const english = content.english === true;
  const lang = english ? chosenLang : 'es';

  const latest = useRef(content);
  const preset = useRef(initial.preset);
  const [presetKey, setPresetKey] = useState(initial.preset);
  /** The visitor's day the site's notices are shown by. */
  const [today] = useState(() => dayOf(new Date()));
  const built = useRef<string | null>(
    initial.draft?.previewStatus === 'READY' ? structureOf(initial.content as Content) : null,
  );
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef(false);
  /**
   * A link or unlink asks for the preview to be built again, whatever the content says: `asked`
   * counts the requests and `served` the last one a save carried to a successful end.
   */
  const forceRebuild = useRef({ asked: 0, served: 0 });
  const again = useRef(false);
  const iframe = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  // The desktop preview is the site at DESKTOP_WIDTH, scaled to the space there is.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setScale(Math.min(1, entry.contentRect.width / DESKTOP_WIDTH));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [view.draft?.previewStatus]);

  /** The live texts and theme to the preview. */
  const push = useCallback((next: Content) => {
    // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- the preview is a sandboxed iframe without allow-same-origin, an opaque origin no target but * can reach; both sides check event.source
    iframe.current?.contentWindow?.postMessage(
      { type: 'cq-edit', texts: liveTexts(next), vars: themeVars(next.theme) },
      '*',
    );
  }, []);

  const apply = useCallback((result: EditorResult, rebuilt: string | null) => {
    if (!result.ok) {
      setErrors(result.errors);
      setStatus(result.message === 'invalid' ? 'invalid' : 'failed');
      return false;
    }
    setErrors({});
    setView((current) => viewAfter(current, result));
    if (rebuilt !== null) {
      if (result.view.draft?.previewStatus === 'READY') {
        built.current = rebuilt;
        setFrame((n) => n + 1);
      } else {
        built.current = null;
      }
    }
    setStatus(result.view.draft?.previewStatus === 'FAILED' ? 'failed' : 'saved');
    return true;
  }, []);

  const save = useCallback(
    async function run(): Promise<void> {
      if (inFlight.current) {
        again.current = true;
        return;
      }
      inFlight.current = true;
      const snapshot = latest.current;
      const structure = structureOf(snapshot);
      const asked = forceRebuild.current.asked;
      const rebuild = needsRebuild(asked > forceRebuild.current.served, structure, built.current);
      setStatus(rebuild ? 'building' : 'saving');
      const result = await saveDraftAction(locale, projectId, {
        content: snapshot,
        preset: preset.current,
        rebuild,
      });
      inFlight.current = false;
      // Served only when the save worked: a failed one leaves the request for the next.
      if (result.ok) forceRebuild.current.served = Math.max(forceRebuild.current.served, asked);
      apply(result, rebuild ? structure : null);
      if (again.current) {
        again.current = false;
        void run();
      }
    },
    [apply, locale, projectId],
  );

  const set = useCallback(
    (path: string, value: Json | undefined) => {
      let next = setAt(
        latest.current,
        path,
        path === 'contact.whatsapp' && typeof value === 'string'
          ? value.replace(/\D/g, '') || undefined
          : value,
      );
      // Hours written by hand no longer match the machine-readable ones.
      if (path.startsWith('hours')) next = setAt(next, 'openingHoursSpec', undefined);
      latest.current = next;
      setContent(next);
      setPublished(false);
      push(next);
      setStatus('pending');
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), SAVE_AFTER_MS);
    },
    [push, save],
  );

  // The preview tells when it is ready: it then gets what changed while it was being built.
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source !== iframe.current?.contentWindow) return;
      if ((event.data as { type?: string } | null)?.type === 'cq-ready') push(latest.current);
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [push]);

  // A draft without a preview (or the first visit) builds one.
  useEffect(() => {
    if (initial.draft?.previewStatus !== 'READY') void save();
  }, [initial.draft?.previewStatus, save]);

  // Leaving with changes not saved yet asks first.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (status === 'pending' || status === 'saving' || status === 'building')
        event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [status]);

  /** The preview is wanted again (the menu was linked or unlinked, or the person asked). */
  const reloadPreview = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    forceRebuild.current.asked += 1;
    void save();
  }, [save]);
  /** The menu's state came from the site, not from the draft: show it whatever happens to the save. */
  const takeMenu = useCallback((menu: SiteMenu) => {
    setView((current) => withMenu(current, menu));
  }, []);

  const upload = useCallback(
    async (file: File) => {
      const body = new FormData();
      body.append('photo', file);
      const result = await uploadEditorPhotoAction(locale, projectId, body);
      return 'file' in result ? result.file : null;
    },
    [locale, projectId],
  );

  const scrollPreview = (part: string) => {
    // Back from the menu's page: the home page loads again (at its top).
    if (page !== '') {
      setPage('');
      return;
    }
    const anchor = ANCHORS[part];
    if (anchor)
      // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- the preview is a sandboxed iframe without allow-same-origin, an opaque origin no target but * can reach; both sides check event.source
      iframe.current?.contentWindow?.postMessage({ type: 'cq-edit', scrollTo: anchor }, '*');
  };

  const chooseStyle = async (key: string) => {
    if (key === presetKey || !window.confirm(t('styleConfirm', { name: presetNames[key] ?? key })))
      return;
    if (timer.current) clearTimeout(timer.current);
    setStatus('building');
    const result = await applyStyleAction(locale, projectId, key);
    if (result.ok) {
      preset.current = result.view.preset;
      setPresetKey(result.view.preset);
      latest.current = result.view.content as Content;
      setContent(latest.current);
    }
    apply(result, result.ok ? structureOf(result.view.content as Content) : null);
  };

  const publish = async () => {
    if (timer.current) clearTimeout(timer.current);
    if (status === 'pending') await save();
    setStatus('saving');
    const result = await publishDraftAction(locale, projectId);
    if (apply(result, null)) {
      setPublished(true);
      built.current = null;
    }
  };

  const discard = async () => {
    if (!window.confirm(t('discardConfirm'))) return;
    if (timer.current) clearTimeout(timer.current);
    if (await discardDraftAction(locale, projectId)) window.location.reload();
  };

  const context = useMemo(
    () => ({ content, set, errors, preset: presetKey, upload, lang }),
    [content, set, errors, presetKey, upload, lang],
  );
  const busy = status === 'pending' || status === 'saving' || status === 'building';
  // Something to publish: the draft differs from what is online.
  const changed =
    view.draft !== null &&
    (presetKey !== view.published.preset ||
      JSON.stringify(content) !== JSON.stringify(view.published.content));
  const sectionsOrder = useMemo(() => {
    const order = Array.isArray(content.sections) ? (content.sections as string[]) : [];
    return [...new Set([...order, ...SECTION_KEYS])];
  }, [content.sections]);
  const missing = english
    ? missingEnglish(content, { menu: menuCountsInEnglish(view.menu) }).length
    : 0;
  // The preview shows the page being edited, in the language being edited.
  const previewPage = lang === 'en' ? (page ? `en/${page}` : 'en') : page;
  // The legal notice needs these: an empty one is pointed out on its part of the form.
  const legalMissing = (['legal.taxId', 'legal.address'] as const).some(
    (path) => !String(getAt(content, path) ?? '').trim(),
  );
  const statusLabel = published
    ? t('status.published')
    : status === 'saved'
      ? t(changed ? 'status.savedUnpublished' : 'status.upToDate')
      : t(`status.${status}`);
  /** Opens (already done by its part) and focuses the first field to fix. */
  const firstError = () => {
    const field = document.querySelector<HTMLElement>('[data-editor-forms] [aria-invalid="true"]');
    field?.scrollIntoView({ block: 'center' });
    field?.focus({ preventScroll: true });
  };
  // The account's booking pages, plus the one the site links to when it isn't among them.
  const bookingUrl = getAt(content, 'booking.url');
  const bookingOptions = view.bookingPages.map((page) => ({
    value: page.url,
    label: page.enabled ? page.title : t('bookingPaused', { title: page.title }),
  }));
  if (
    typeof bookingUrl === 'string' &&
    bookingUrl &&
    !bookingOptions.some((o) => o.value === bookingUrl)
  )
    bookingOptions.push({ value: bookingUrl, label: t('bookingOther', { url: bookingUrl }) });
  const fonts = (['fraunces', 'playfair', 'outfit', 'inter'] as const).map((value) => ({
    value,
    label: t(`fonts.${value}`),
  }));

  return (
    <EditorContext.Provider value={context}>
      <div className={styles.toolbar}>
        <output className={styles.status} aria-live="polite">
          {statusLabel}
        </output>
        <div className={styles.toolbarActions}>
          <div className={styles.viewTabs}>
            <TabList
              label={t('viewLabel')}
              value={tab}
              onChange={setTab}
              items={[
                { value: 'edit', label: t('tabEdit'), controls: 'site-editor-forms' },
                { value: 'preview', label: t('tabPreview'), controls: 'site-editor-preview' },
              ]}
            />
          </div>
          {changed ? (
            <button
              type="button"
              className={styles.link}
              onClick={() => void discard()}
              disabled={busy}
            >
              {t('discard')}
            </button>
          ) : null}
          <button
            type="button"
            className={styles.primary}
            onClick={() => void publish()}
            disabled={!changed || busy || status === 'invalid'}
          >
            {t('publish')}
          </button>
        </div>
      </div>
      {status === 'invalid' ? (
        <p className={styles.banner}>
          {t('invalidBody')}{' '}
          <button type="button" className={styles.bannerLink} onClick={firstError}>
            {t('invalidGo')}
          </button>
        </p>
      ) : null}
      {view.draft?.previewStatus === 'FAILED' ? (
        <p className={styles.banner}>{t('buildFailed')}</p>
      ) : null}
      {published ? (
        <p className={styles.bannerOk}>
          {t('publishedBody')}{' '}
          <a href={liveUrl} target="_blank" rel="noopener noreferrer">
            {liveUrl}
          </a>
        </p>
      ) : null}

      <div className={styles.layout} data-tab={tab}>
        <div id="site-editor-forms" className={styles.forms} data-editor-forms>
          {english ? (
            <div className={styles.langBar}>
              <TabList
                label={t('english.editing')}
                value={lang}
                onChange={setLang}
                items={[
                  { value: 'es', label: 'Español', lang: 'es' },
                  { value: 'en', label: 'English', lang: 'en' },
                ]}
              />
              <span className={styles.hint}>
                {lang === 'en'
                  ? t('english.editingEnglish')
                  : t('english.missing', { count: missing })}
              </span>
            </div>
          ) : null}
          <Part paths={['theme']} summary={t('parts.design')} open>
            <div className={styles.stack}>
              <div>
                <p className={styles.label}>{t('style')}</p>
                <p className={styles.hint}>{t('styleHint')}</p>
                <ul className={styles.styles}>
                  {view.presets.map((item) => (
                    <li key={item.key}>
                      <button
                        type="button"
                        className={styles.styleButton}
                        aria-pressed={item.key === presetKey}
                        disabled={busy}
                        onClick={() => void chooseStyle(item.key)}
                      >
                        <span className={styles.swatches} aria-hidden="true">
                          <span style={{ background: item.theme.primary }} />
                          <span style={{ background: item.theme.background }} />
                          <span style={{ background: item.theme.text }} />
                        </span>
                        {presetNames[item.key] ?? item.key}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
              <div className={styles.row}>
                <ColorField path="theme.primary" label={t('colors.primary')} />
                <ColorField
                  path="theme.primaryText"
                  label={t('colors.primaryText')}
                  against={{ path: 'theme.primary', label: t('colors.primary') }}
                />
              </div>
              <div className={styles.row}>
                <ColorField path="theme.background" label={t('colors.background')} />
                <ColorField path="theme.surface" label={t('colors.surface')} />
              </div>
              <div className={styles.row}>
                <ColorField
                  path="theme.text"
                  label={t('colors.text')}
                  against={{ path: 'theme.background', label: t('colors.background') }}
                />
                <ColorField
                  path="theme.muted"
                  label={t('colors.muted')}
                  against={{ path: 'theme.surface', label: t('colors.surface') }}
                />
              </div>
              <div className={styles.row}>
                <SelectField path="theme.headingFont" label={t('headingFont')} options={fonts} />
                <SelectField
                  path="theme.bodyFont"
                  label={t('bodyFont')}
                  options={fonts.filter(
                    (font) => font.value === 'inter' || font.value === 'outfit',
                  )}
                />
                <SelectField
                  path="theme.corners"
                  label={t('corners')}
                  options={(['square', 'soft', 'round'] as const).map((value) => ({
                    value,
                    label: t(`cornerNames.${value}`),
                  }))}
                />
              </div>
            </div>
          </Part>

          <Part paths={['english', 'en']} summary={t('parts.languages')}>
            <div className={styles.stack}>
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={english}
                  onChange={(event) => {
                    // Off keeps the English texts, so turning it back on restores them.
                    set('english', event.target.checked ? true : undefined);
                    if (!event.target.checked) setLang('es');
                  }}
                />
                {t('english.switch')}
              </label>
              <p className={styles.hint}>{t('english.hint')}</p>
              {english ? (
                <p className={styles.hint}>
                  {t('english.missing', { count: missing })}{' '}
                  {missing > 0 ? (
                    <button type="button" className={styles.link} onClick={() => setLang('en')}>
                      {t('english.translate')}
                    </button>
                  ) : null}
                </p>
              ) : null}
            </div>
          </Part>

          <Part
            paths={['notices']}
            summary={t('parts.notices')}
            onOpen={() => scrollPreview('notices')}
          >
            <div className={styles.stack}>
              <p className={styles.hint}>{t('noticesHint')}</p>
              <ListField
                path="notices"
                label={t('notices')}
                addLabel={t('addNotice')}
                blank={{ text: '', until: today }}
                max={5}
                render={(item) => {
                  const notice = (getAt(content, item) ?? {}) as { from?: string; until?: string };
                  const state = noticeState(notice, today);
                  return (
                    <>
                      <TextField
                        path={`${item}.text`}
                        label={t('noticeText')}
                        placeholder={t('noticePlaceholder')}
                        max={200}
                        rows={2}
                        required
                      />
                      <div className={styles.row}>
                        <DateField
                          path={`${item}.from`}
                          label={t('noticeFrom')}
                          hint={t('noticeFromHint')}
                        />
                        <DateField path={`${item}.until`} label={t('noticeUntil')} />
                      </div>
                      <p className={styles.noticeState} data-state={state}>
                        {t(`noticeStates.${state}`, {
                          from: notice.from
                            ? new Date(`${notice.from}T00:00:00`).toLocaleDateString(locale, {
                                day: 'numeric',
                                month: 'long',
                              })
                            : '',
                        })}
                      </p>
                    </>
                  );
                }}
              />
            </div>
          </Part>

          <Part paths={['business']} summary={t('parts.business')}>
            <div className={styles.stack}>
              <TextField path="business.name" label={t('businessName')} max={80} required />
              <TextField
                path="business.tagline"
                label={t('tagline')}
                hint={t('taglineHint')}
                max={80}
              />
              <TextField
                path="business.description"
                label={t('description')}
                hint={t('descriptionHint')}
                max={300}
                rows={3}
                required
              />
              <div className={styles.row}>
                <SelectField
                  path="business.schemaType"
                  label={t('schemaType')}
                  hint={t('schemaTypeHint')}
                  options={[
                    ...new Set([
                      ...SCHEMA_TYPES,
                      String(getAt(content, 'business.schemaType') ?? 'LocalBusiness'),
                    ]),
                  ].map((value) => ({
                    value,
                    label: t.has(`schemaTypes.${value}` as never)
                      ? t(`schemaTypes.${value}` as never)
                      : value,
                  }))}
                />
                <SelectField
                  path="business.priceRange"
                  label={t('priceRange')}
                  optional={t('none')}
                  options={['€', '€€', '€€€', '€€€€'].map((value) => ({ value, label: value }))}
                />
              </div>
            </div>
          </Part>

          <Part paths={['hero']} summary={t('parts.hero')}>
            <div className={styles.stack}>
              <TextField
                path="hero.eyebrow"
                label={t('eyebrow')}
                hint={t('eyebrowHint')}
                max={80}
              />
              <TextField path="hero.title" label={t('headline')} max={120} required />
              <TextField path="hero.text" label={t('heroText')} max={400} rows={3} required />
              <ImageField path="hero.image" label={t('heroImage')} />
              <LinkField path="hero.primary" label={t('primaryButton')} />
              <Toggle
                path="hero.secondary"
                label={t('secondaryButton')}
                blank={() => ({ label: t('defaults.secondary'), href: '#servicios' })}
              >
                <LinkField path="hero.secondary" label={t('secondaryLabel')} />
              </Toggle>
              <ListField
                path="hero.facts"
                label={t('facts')}
                addLabel={t('addFact')}
                blank={{ value: '', label: '' }}
                max={3}
                render={(item) => (
                  <div className={styles.row}>
                    <TextField
                      path={`${item}.value`}
                      label={t('factValue')}
                      placeholder="15 años"
                      max={20}
                      required
                    />
                    <TextField
                      path={`${item}.label`}
                      label={t('factLabel')}
                      placeholder="en el barrio"
                      max={40}
                      required
                    />
                  </div>
                )}
              />
            </div>
          </Part>

          <Part paths={['sections', 'navLabels']} summary={t('parts.sections')}>
            <div className={styles.stack}>
              <p className={styles.hint}>{t('sectionsHint')}</p>
              <ol className={styles.order}>
                {sectionsOrder.map((key, index) => (
                  <li key={key}>
                    <span>
                      {t(`sectionNames.${key}` as never)}
                      {content[key] === undefined ? <em> · {t('hidden')}</em> : null}
                    </span>
                    <span className={styles.itemActions}>
                      <button
                        type="button"
                        className={styles.icon}
                        aria-label={t('moveUp')}
                        disabled={index === 0}
                        onClick={() => {
                          const next = [...sectionsOrder];
                          [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
                          set('sections', next);
                        }}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className={styles.icon}
                        aria-label={t('moveDown')}
                        disabled={index === sectionsOrder.length - 1}
                        onClick={() => {
                          const next = [...sectionsOrder];
                          [next[index + 1], next[index]] = [next[index]!, next[index + 1]!];
                          set('sections', next);
                        }}
                      >
                        ↓
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
              <div className={styles.row}>
                {SECTION_KEYS.map((key) => (
                  <TextField
                    key={key}
                    path={`navLabels.${key}`}
                    label={t('navLabel', { section: t(`sectionNames.${key}`) })}
                    placeholder={t(`sectionNames.${key}`)}
                    max={30}
                  />
                ))}
              </div>
            </div>
          </Part>

          <Part
            paths={['services']}
            summary={t('sectionNames.services')}
            onOpen={() => scrollPreview('services')}
          >
            <Toggle
              path="services"
              label={t('show', { section: t('sectionNames.services') })}
              blank={() => ({ title: t('sectionNames.services'), items: [{ name: '' }] })}
            >
              <TextField path="services.title" label={t('sectionTitle')} max={80} required />
              <TextField path="services.intro" label={t('intro')} max={300} rows={2} />
              <ListField
                path="services.items"
                label={t('services')}
                addLabel={t('addService')}
                blank={{ name: '' }}
                min={1}
                max={24}
                render={(item) => (
                  <>
                    <div className={styles.row}>
                      <TextField path={`${item}.name`} label={t('serviceName')} max={80} required />
                      <TextField
                        path={`${item}.price`}
                        label={t('price')}
                        placeholder="25 €"
                        max={30}
                      />
                    </div>
                    <TextField
                      path={`${item}.description`}
                      label={t('serviceDescription')}
                      max={200}
                      rows={2}
                    />
                  </>
                )}
              />
              <TextField path="services.note" label={t('note')} max={300} />
            </Toggle>
          </Part>

          <Part
            paths={['about']}
            summary={t('sectionNames.about')}
            onOpen={() => scrollPreview('about')}
          >
            <Toggle
              path="about"
              label={t('show', { section: t('sectionNames.about') })}
              blank={() => ({ title: t('sectionNames.about'), paragraphs: [''] })}
            >
              <TextField path="about.title" label={t('sectionTitle')} max={120} required />
              <ListField
                path="about.paragraphs"
                label={t('paragraphs')}
                addLabel={t('addParagraph')}
                blank=""
                min={1}
                max={6}
                render={(item) => (
                  <TextField path={item} label={t('paragraph')} max={1200} rows={4} required />
                )}
              />
              <ImageField path="about.image" label={t('aboutImage')} removable />
              <ListField
                path="about.highlights"
                label={t('highlights')}
                addLabel={t('addHighlight')}
                blank=""
                max={6}
                render={(item) => (
                  <TextField path={item} label={t('highlight')} max={120} required />
                )}
              />
            </Toggle>
          </Part>

          <Part
            paths={['gallery']}
            summary={t('sectionNames.gallery')}
            onOpen={() => scrollPreview('gallery')}
          >
            <Toggle
              path="gallery"
              label={t('show', { section: t('sectionNames.gallery') })}
              blank={() => ({
                title: t('sectionNames.gallery'),
                images: [getAt(latest.current, 'hero.image') ?? { file: '', alt: '' }],
              })}
            >
              <TextField path="gallery.title" label={t('sectionTitle')} max={80} required />
              <TextField path="gallery.intro" label={t('intro')} max={300} rows={2} />
              <Gallery />
            </Toggle>
          </Part>

          <Part
            paths={['testimonials', 'contact.reviewUrl']}
            summary={t('sectionNames.testimonials')}
            onOpen={() => scrollPreview('testimonials')}
          >
            <Toggle
              path="testimonials"
              label={t('show', { section: t('sectionNames.testimonials') })}
              blank={() => ({
                title: t('sectionNames.testimonials'),
                items: [{ quote: '', author: '' }],
              })}
            >
              <TextField path="testimonials.title" label={t('sectionTitle')} max={80} required />
              <ListField
                path="testimonials.items"
                label={t('reviews')}
                addLabel={t('addReview')}
                blank={{ quote: '', author: '' }}
                min={1}
                max={9}
                render={(item) => (
                  <>
                    <TextField
                      path={`${item}.quote`}
                      label={t('quote')}
                      hint={t('quoteHint')}
                      max={600}
                      rows={3}
                      required
                    />
                    <div className={styles.row}>
                      <TextField path={`${item}.author`} label={t('author')} max={80} required />
                      <TextField path={`${item}.detail`} label={t('detail')} max={80} />
                    </div>
                  </>
                )}
              />
            </Toggle>
            <TextField
              path="contact.reviewUrl"
              label={t('reviewUrl')}
              hint={t('reviewUrlHint')}
              placeholder="https://g.page/r/…/review"
              max={500}
            />
          </Part>

          <Part
            paths={['banner']}
            summary={t('parts.banner')}
            onOpen={() => scrollPreview('banner')}
          >
            <Toggle
              path="banner"
              label={t('showBanner')}
              blank={() => ({
                title: '',
                link: { label: t('defaults.bannerLink'), href: '#contacto' },
              })}
            >
              <TextField path="banner.title" label={t('bannerTitle')} max={120} required />
              <TextField path="banner.text" label={t('bannerText')} max={300} rows={2} />
              <LinkField path="banner.link" label={t('bannerLink')} />
            </Toggle>
          </Part>

          <Part
            paths={['menu']}
            summary={t('parts.menu')}
            onOpen={() => {
              const shown = view.menu.link
                ? view.menu.link.enabled && !view.menu.link.suspended
                : view.menu.legacy && content.menu !== undefined;
              if (view.menu.enabled && shown) setPage('carta');
            }}
          >
            {view.menu.enabled && view.menu.legacy ? (
              <>
                <p className={styles.hint}>{t('menuHint')}</p>
                <Toggle
                  path="menu"
                  label={t('showMenu')}
                  blank={() => ({
                    title: t('defaults.menuTitle'),
                    categories: [{ name: '', items: [{ name: '' }] }],
                  })}
                >
                  <TextField
                    path="menu.title"
                    label={t('menuTitle')}
                    hint={t('menuTitleHint')}
                    max={80}
                    required
                  />
                  <TextField path="menu.intro" label={t('intro')} max={300} rows={2} />
                  <ListField
                    path="menu.categories"
                    label={t('menuCategories')}
                    addLabel={t('addCategory')}
                    blank={{ name: '', items: [{ name: '' }] }}
                    min={1}
                    max={20}
                    render={(category) => (
                      <>
                        <TextField
                          path={`${category}.name`}
                          label={t('categoryName')}
                          placeholder={t('categoryPlaceholder')}
                          max={80}
                          required
                        />
                        <ListField
                          path={`${category}.items`}
                          label={t('menuItems')}
                          addLabel={t('addMenuItem')}
                          blank={{ name: '' }}
                          min={1}
                          max={60}
                          render={(item) => (
                            <>
                              <div className={styles.row}>
                                <TextField
                                  path={`${item}.name`}
                                  label={t('menuItemName')}
                                  max={120}
                                  required
                                />
                                <TextField
                                  path={`${item}.price`}
                                  label={t('price')}
                                  placeholder="9,50 €"
                                  max={30}
                                />
                              </div>
                              <TextField
                                path={`${item}.description`}
                                label={t('menuItemDescription')}
                                max={300}
                                rows={2}
                              />
                              <AllergensField path={`${item}.allergens`} label={t('allergens')} />
                            </>
                          )}
                        />
                      </>
                    )}
                  />
                  <TextField
                    path="menu.note"
                    label={t('menuNote')}
                    hint={t('menuNoteHint')}
                    max={300}
                  />
                </Toggle>
              </>
            ) : view.menu.enabled ? (
              <MenuLinkBlock
                locale={locale}
                projectId={projectId}
                menu={view.menu}
                english={english}
                menuAppUrl={menuAppUrl}
                busy={busy}
                onChanged={(menu) => {
                  takeMenu(menu);
                  setPage('');
                  reloadPreview();
                }}
                onState={takeMenu}
                onReload={reloadPreview}
              />
            ) : (
              <div className={styles.stack}>
                <p className={styles.hint}>{t('menuLocked')}</p>
                <p className={styles.links}>
                  <Link
                    className={styles.small}
                    href={{
                      pathname: '/portal/support/new',
                      query: {
                        project: projectId,
                        title: t('menuRequestTitle'),
                        body: t('menuRequestBody'),
                      },
                    }}
                  >
                    {t('menuRequest')}
                  </Link>
                </p>
              </div>
            )}
          </Part>

          <Part
            paths={['booking']}
            summary={t('parts.booking')}
            onOpen={() => scrollPreview('contact')}
          >
            <p className={styles.hint}>{t('bookingHint')}</p>
            {view.bookingPages.length > 0 || content.booking !== undefined ? (
              <Toggle
                path="booking"
                label={t('showBooking')}
                blank={() => ({
                  url: view.bookingPages[0]?.url ?? '',
                  label: t('defaults.bookingLabel'),
                })}
              >
                <SelectField path="booking.url" label={t('bookingPage')} options={bookingOptions} />
                <TextField path="booking.label" label={t('bookingLabel')} max={40} required />
              </Toggle>
            ) : null}
            {view.bookingPages.length === 0 ? (
              <div className={styles.stack}>
                <p className={styles.hint}>{t('bookingNone')}</p>
                <p className={styles.links}>
                  <a
                    className={styles.small}
                    href={newBookingPageUrl}
                    target="_blank"
                    rel="noopener"
                  >
                    {t('bookingCreate')}
                  </a>
                  <button
                    type="button"
                    className={styles.small}
                    onClick={() => window.location.reload()}
                  >
                    {t('bookingReload')}
                  </button>
                </p>
              </div>
            ) : null}
          </Part>

          <Part
            paths={['contactSection', 'contact', 'hours']}
            summary={t('parts.contact')}
            onOpen={() => scrollPreview('contact')}
          >
            <div className={styles.stack}>
              <TextField path="contactSection.title" label={t('contactTitle')} max={80} required />
              <TextField path="contactSection.intro" label={t('intro')} max={300} rows={2} />
              <div className={styles.row}>
                <TextField path="contact.phone" label={t('phone')} max={30} />
                <TextField
                  path="contact.whatsapp"
                  label={t('whatsapp')}
                  hint={t('whatsappHint')}
                  max={15}
                />
                <TextField path="contact.email" label={t('email')} max={254} />
              </div>
              <Toggle
                path="contact.address"
                label={t('showAddress')}
                blank={() => ({ street: '', city: '', region: '' })}
              >
                <div className={styles.row}>
                  <TextField path="contact.address.street" label={t('street')} max={120} required />
                  <TextField path="contact.address.postalCode" label={t('postalCode')} max={10} />
                </div>
                <div className={styles.row}>
                  <TextField path="contact.address.city" label={t('city')} max={80} required />
                  <TextField path="contact.address.region" label={t('region')} max={80} required />
                </div>
              </Toggle>
              <TextField
                path="contact.mapsUrl"
                label={t('mapsUrl')}
                hint={t('mapsUrlHint')}
                max={500}
              />
              <ListField
                path="hours"
                label={t('hours')}
                addLabel={t('addHours')}
                blank={{ days: '', hours: '' }}
                max={10}
                render={(item) => (
                  <div className={styles.row}>
                    <TextField
                      path={`${item}.days`}
                      label={t('days')}
                      placeholder={t('daysPlaceholder')}
                      max={60}
                      required
                    />
                    <TextField
                      path={`${item}.hours`}
                      label={t('hoursRow')}
                      placeholder="9:00–20:00"
                      max={60}
                      required
                    />
                  </div>
                )}
              />
            </div>
          </Part>

          <Part paths={['social']} summary={t('parts.social')}>
            <div className={styles.stack}>
              {(['instagram', 'facebook', 'tiktok', 'x'] as const).map((network) => (
                <TextField
                  key={network}
                  path={`social.${network}`}
                  label={t(`networks.${network}`)}
                  placeholder={`https://${network === 'x' ? 'x' : network}.com/…`}
                  max={500}
                />
              ))}
            </div>
          </Part>

          <Part
            paths={['legal', 'footerNote']}
            summary={t('parts.legal')}
            missing={legalMissing}
            id="legal"
          >
            <div className={styles.stack}>
              <p className={styles.hint}>{t('legalHint')}</p>
              <TextField path="legal.owner" label={t('legalOwner')} max={160} required />
              <div className={styles.row}>
                <TextField path="legal.taxId" label={t('taxId')} max={20} required />
                <TextField path="legal.email" label={t('legalEmail')} max={254} required />
              </div>
              <TextField path="legal.address" label={t('legalAddress')} max={200} required />
              <TextField
                path="legal.registry"
                label={t('registry')}
                hint={t('registryHint')}
                max={300}
              />
              <TextField
                path="footerNote"
                label={t('footerNote')}
                hint={t('footerNoteHint')}
                max={300}
              />
            </div>
          </Part>
        </div>

        <div id="site-editor-preview" className={styles.preview}>
          <div className={styles.previewBar}>
            <span>{t('previewTitle')}</span>
            <div className={styles.widthTabs}>
              <TabList
                label={t('widthLabel')}
                value={width}
                onChange={setWidth}
                items={[
                  { value: 'desktop', label: t('desktop') },
                  { value: 'phone', label: t('phoneView') },
                ]}
              />
            </div>
          </div>
          {view.draft?.previewStatus === 'READY' ? (
            <div ref={box} className={styles.frameBox} data-width={width}>
              <iframe
                key={frame}
                ref={iframe}
                src={`${view.draft.previewUrl}${previewPage}?v=${frame}`}
                title={t('previewTitle')}
                sandbox="allow-scripts"
                className={styles.frame}
                style={
                  width === 'desktop' && scale < 1
                    ? {
                        width: `${DESKTOP_WIDTH}px`,
                        height: `${100 / scale}%`,
                        transform: `scale(${scale})`,
                      }
                    : undefined
                }
                onLoad={() => push(latest.current)}
              />
            </div>
          ) : (
            <div className={styles.frameEmpty}>
              {status === 'building' ? t('status.building') : t('previewMissing')}
            </div>
          )}
        </div>
      </div>
    </EditorContext.Provider>
  );
}

/**
 * A part of the form, folded: its title says when a field inside has to be fixed (it then opens)
 * or when something the site needs is missing.
 */
function Part({
  paths,
  summary,
  id,
  open,
  onOpen,
  missing,
  children,
}: {
  /** The content paths its fields edit. */
  paths: string[];
  summary: string;
  /** Linked to as `#<id>`: such a link opens it. */
  id?: string;
  open?: boolean;
  onOpen?: () => void;
  missing?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations('SiteEditor');
  const errors = useContext(EditorContext)?.errors ?? {};
  const invalid = Object.keys(errors).some((key) =>
    paths.some((path) => key === path || key.startsWith(`${path}.`)),
  );
  const ref = useRef<HTMLDetailsElement>(null);
  // A field to fix is never left folded away.
  useEffect(() => {
    if (invalid && ref.current) ref.current.open = true;
  }, [invalid]);
  useEffect(() => {
    if (!id || window.location.hash !== `#${id}` || !ref.current) return;
    ref.current.open = true;
    ref.current.scrollIntoView({ block: 'start' });
  }, [id]);
  return (
    <details
      ref={ref}
      id={id}
      className={styles.part}
      open={open}
      onToggle={(event) => {
        if (event.currentTarget.open) onOpen?.();
      }}
    >
      <summary>
        {summary}
        {invalid ? (
          <span className={styles.flag} data-tone="danger">
            {t('partInvalid')}
          </span>
        ) : missing ? (
          <span className={styles.flag}>{t('partMissing')}</span>
        ) : null}
      </summary>
      {children}
    </details>
  );
}

/** The gallery's photos: each described, removable, and new ones uploaded (1 to 12). */
function Gallery() {
  const t = useTranslations('SiteEditor');
  return (
    <ListField
      path="gallery.images"
      label={t('photos')}
      addLabel={t('addPhoto')}
      blank={{ file: '', alt: '' }}
      min={1}
      max={12}
      render={(item) => <ImageField path={item} label={t('photo')} />}
    />
  );
}
